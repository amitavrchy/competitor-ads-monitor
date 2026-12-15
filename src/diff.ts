import { normalizeText, sha256 } from './hash.js';
import type { Ad, AdChange, MonitorState, SourceName, StoredAdState } from './types.js';

/**
 * Hash of the fields that define an ad's creative. Volatile fields
 * (scrapedAt, lastShownAt, regions ordering) are deliberately excluded.
 */
export function creativeFingerprint(ad: Ad): string {
    const parts = [
        ad.format,
        normalizeText(ad.headline),
        normalizeText(ad.body),
        normalizeText(ad.callToAction),
        normalizeText(ad.landingPageUrl),
        [...ad.mediaUrls].sort().join('|'),
    ];
    return sha256(parts.join('␟'));
}

export function scopeKey(source: SourceName, target: string): string {
    return `${source}::${target.toLowerCase()}`;
}

export interface DiffResult {
    newAds: AdChange[];
    changed: AdChange[];
    removed: AdChange[];
    unchanged: Ad[];
    nextState: MonitorState;
}

/**
 * Compare current ads against stored state.
 *
 * @param succeededScopes `scopeKey(source, target)` for every (source, target) that was
 *   fetched successfully. Removals are only computed inside these scopes, so a failed
 *   scrape never looks like "all ads removed".
 */
export function diffAds(previous: MonitorState | null, current: Ad[], succeededScopes: Set<string>, now: Date): DiffResult {
    const nowIso = now.toISOString();
    const prevAds = previous?.ads ?? {};
    const nextAds: Record<string, StoredAdState> = {};
    const newAds: AdChange[] = [];
    const changed: AdChange[] = [];
    const unchanged: Ad[] = [];
    const seen = new Set<string>();

    for (const ad of current) {
        if (seen.has(ad.id)) continue; // de-dupe across regions
        seen.add(ad.id);
        const prev = prevAds[ad.id];
        // Detail enrichment failed this run: the fingerprint would differ only because fields are missing.
        const fingerprint = ad.detailsIncomplete && prev ? prev.fingerprint : creativeFingerprint(ad);
        const landingPageHash = ad.landingPage && !ad.landingPage.error ? ad.landingPage.hash : undefined;

        nextAds[ad.id] = {
            id: ad.id,
            source: ad.source,
            target: ad.target,
            advertiserName: ad.advertiserName,
            headline: ad.headline,
            landingPageUrl: ad.landingPageUrl,
            adLibraryUrl: ad.adLibraryUrl,
            fingerprint,
            // Keep the last known landing hash if this run didn't snapshot.
            landingPageHash: landingPageHash ?? prev?.landingPageHash,
            firstSeenAt: prev?.firstSeenAt ?? nowIso,
            lastSeenAt: nowIso,
        };

        if (!prev) {
            newAds.push({ changeType: 'new', ad });
            continue;
        }
        const changedFields: AdChange['changedFields'] = [];
        if (prev.fingerprint !== fingerprint) changedFields.push('creative');
        if (landingPageHash && prev.landingPageHash && prev.landingPageHash !== landingPageHash) changedFields.push('landingPage');
        if (changedFields.length) changed.push({ changeType: 'changed', ad, previous: prev, changedFields });
        else unchanged.push(ad);
    }

    const removed: AdChange[] = [];
    for (const prev of Object.values(prevAds)) {
        if (seen.has(prev.id)) continue;
        if (succeededScopes.has(scopeKey(prev.source, prev.target))) {
            removed.push({ changeType: 'removed', previous: prev });
        } else {
            // Scope failed or wasn't monitored this run — carry state forward untouched.
            nextAds[prev.id] = prev;
        }
    }

    return {
        newAds,
        changed,
        removed,
        unchanged,
        nextState: { version: 1, updatedAt: nowIso, ads: nextAds },
    };
}
