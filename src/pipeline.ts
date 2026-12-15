import { diffAds, scopeKey } from './diff.js';
import { mockLandingPageHtml } from './fixtures/mock-ads.js';
import type { ActorInput } from './input.js';
import { notifyAll, type FetchLike, type PostOptions, type SendResult } from './notify/index.js';
import { adapters as defaultAdapters, type SourceAdapter } from './sources/index.js';
import { normalizeFetchResult } from './sources/types.js';
import { buildSnapshot, fetchLandingPageSnapshot, type RenderPage } from './snapshot.js';
import type { StateStore } from './state.js';
import type { Ad, AdChange, ChangeType, LandingPageSnapshot, RunSummary, SourceName } from './types.js';

/** Pay-per-event event names (must match .actor/actor.json pricing). */
export type ChargeEvent = 'target-monitored' | 'new-ad' | 'landing-page-snapshot';

export interface Logger {
    info(msg: string): void;
    warning(msg: string): void;
    debug?(msg: string): void;
}

export interface PipelineDeps {
    stateStore: StateStore;
    adapters?: Record<SourceName, SourceAdapter>;
    /** Fetch for notifications (and for scraping when `httpFetch` is not given). Tests inject fakes here. */
    fetchImpl?: FetchLike;
    /** Throttled/retrying/proxied fetch for ad libraries + landing pages (see createHttpClient). */
    httpFetch?: FetchLike;
    /** Browser fallback for JS-rendered landing pages (see createBrowserRenderer). */
    renderPage?: RenderPage;
    /** Pay-per-event hook; must not throw. Called after the work for the event was done. */
    charge?: (event: ChargeEvent, count: number) => Promise<void>;
    /** Retry tuning for notifications (tests use tiny delays). */
    notifyRetry?: PostOptions;
    now?: Date;
    log?: Logger;
    snapshotConcurrency?: number;
}

/** Shape of each dataset item (see .actor/dataset_schema.json). */
export interface OutputRecord extends Partial<Ad> {
    changeType: ChangeType;
    changedFields?: string[];
    firstSeenAt?: string;
    lastSeenAt?: string;
    stateKey: string;
}

export interface PipelineResult {
    summary: RunSummary;
    records: OutputRecord[];
    notifications: SendResult[];
}

const silentLog: Logger = { info: () => undefined, warning: () => undefined };

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let i = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (i < items.length) {
            const idx = i++;
            out[idx] = await fn(items[idx]!);
        }
    });
    await Promise.all(workers);
    return out;
}

async function snapshotAll(ads: Ad[], input: ActorInput, deps: PipelineDeps, now: Date): Promise<number> {
    const urls = [...new Set(ads.map((a) => a.landingPageUrl).filter((u): u is string => !!u))];
    // TODO: only re-snapshot existing ads every N days to save compute; always snapshot new ones.
    const snaps = await mapLimit(urls, deps.snapshotConcurrency ?? 5, async (url): Promise<[string, LandingPageSnapshot]> => {
        if (input.mockMode) return [url, buildSnapshot(url, mockLandingPageHtml(url), now, { status: 200 })];
        return [url, await fetchLandingPageSnapshot(url, { fetchImpl: deps.httpFetch ?? deps.fetchImpl, now, renderPage: input.renderLandingPages ? deps.renderPage : undefined })];
    });
    const byUrl = new Map(snaps);
    for (const ad of ads) if (ad.landingPageUrl) ad.landingPage = byUrl.get(ad.landingPageUrl);
    return snaps.filter(([, s]) => !s.error).length;
}

function toRecord(change: AdChange | { changeType: 'unchanged'; ad: Ad }, stateKey: string, firstSeenAt?: string): OutputRecord {
    if ('previous' in change && change.changeType === 'removed' && change.previous) {
        const p = change.previous;
        return {
            changeType: 'removed',
            id: p.id,
            source: p.source,
            target: p.target,
            advertiserName: p.advertiserName,
            headline: p.headline,
            landingPageUrl: p.landingPageUrl,
            adLibraryUrl: p.adLibraryUrl,
            firstSeenAt: p.firstSeenAt,
            lastSeenAt: p.lastSeenAt,
            stateKey,
        };
    }
    return {
        ...change.ad!,
        changeType: change.changeType,
        changedFields: 'changedFields' in change ? change.changedFields : undefined,
        firstSeenAt,
        stateKey,
    };
}

/** Core monitor run: fetch → snapshot → diff → persist → notify. Pure w.r.t. injected deps. */
export async function runMonitor(input: ActorInput, deps: PipelineDeps): Promise<PipelineResult> {
    const now = deps.now ?? new Date();
    const log = deps.log ?? silentLog;
    const adapters = deps.adapters ?? defaultAdapters;
    const failures: RunSummary['failures'] = [];
    const succeeded = new Set<string>();
    const ads: Ad[] = [];
    const incompleteScopes: RunSummary['incompleteScopes'] = [];
    const skipped: RunSummary['skipped'] = [];
    const charged: Record<string, number> = {};
    const charge = async (event: ChargeEvent, count: number) => {
        if (!deps.charge || count <= 0) return;
        try {
            await deps.charge(event, count);
            charged[event] = (charged[event] ?? 0) + count;
        } catch (err) {
            log.warning(`Charging ${event} x${count} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    };

    for (const source of input.sources) {
        const adapter = adapters[source];
        for (const target of input.targets) {
            const unsupported = adapter.unsupportedReason?.(target);
            if (unsupported) {
                log.info(`[${source}] ${target}: skipped — ${unsupported}`);
                skipped.push({ source, target, reason: unsupported });
                continue;
            }
            try {
                const result = normalizeFetchResult(
                    await adapter.fetchAds(target, {
                        regions: input.regions,
                        maxAds: input.maxAdsPerTarget,
                        mockMode: input.mockMode,
                        now,
                        fetch: deps.httpFetch,
                        log,
                    }),
                );
                log.info(`[${source}] ${target}: ${result.ads.length} ad(s)${result.notes?.length ? ` (${result.notes.join('; ')})` : ''}`);
                ads.push(...result.ads);
                if (result.complete) succeeded.add(scopeKey(source, target));
                else incompleteScopes.push({ source, target, reason: `reached maxAdsPerTarget=${input.maxAdsPerTarget}; removals not computed` });
                await charge('target-monitored', 1);
            } catch (err) {
                const error = err instanceof Error ? err.message : String(err);
                log.warning(`[${source}] ${target} failed: ${error}`);
                failures.push({ source, target, error });
            }
        }
    }

    if (input.snapshotLandingPages) await charge('landing-page-snapshot', await snapshotAll(ads, input, deps, now));

    const previous = await deps.stateStore.load(input.stateKey);
    const isFirstRun = previous === null;
    const diff = diffAds(previous, ads, succeeded, now);
    await deps.stateStore.save(input.stateKey, diff.nextState);

    const firstSeen = (id: string) => diff.nextState.ads[id]?.firstSeenAt;
    const records: OutputRecord[] = [];
    if (input.onlyNew) {
        records.push(...diff.newAds.map((c) => toRecord(c, input.stateKey, firstSeen(c.ad!.id))));
        if (input.notifyOnChanged) records.push(...diff.changed.map((c) => toRecord(c, input.stateKey, firstSeen(c.ad!.id))));
    } else {
        records.push(...diff.newAds.map((c) => toRecord(c, input.stateKey, firstSeen(c.ad!.id))));
        records.push(...diff.changed.map((c) => toRecord(c, input.stateKey, firstSeen(c.ad!.id))));
        records.push(...diff.unchanged.map((ad) => toRecord({ changeType: 'unchanged', ad }, input.stateKey, firstSeen(ad.id))));
    }
    if (input.notifyOnRemoved) records.push(...diff.removed.map((c) => toRecord(c, input.stateKey)));

    const summary: RunSummary = {
        runStartedAt: now.toISOString(),
        stateKey: input.stateKey,
        targets: input.targets,
        sources: input.sources,
        totals: {
            seen: ads.length,
            new: diff.newAds.length,
            changed: diff.changed.length,
            removed: diff.removed.length,
            unchanged: diff.unchanged.length,
        },
        failures,
        incompleteScopes,
        skipped,
        charged,
        isFirstRun,
    };

    const toNotify: AdChange[] = [
        ...diff.newAds,
        ...(input.notifyOnChanged ? diff.changed : []),
        ...(input.notifyOnRemoved ? diff.removed : []),
    ];
    let notifications: SendResult[] = [];
    if (isFirstRun && !input.notifyOnFirstRun) {
        log.info('First run for this stateKey — baseline stored, notifications skipped (set notifyOnFirstRun to override).');
    } else {
        notifications = await notifyAll(input, { summary, changes: toNotify }, deps.fetchImpl, deps.notifyRetry);
        for (const n of notifications) if (!n.ok) log.warning(`Notification via ${n.channel} failed: ${n.status ?? ''} ${n.error ?? ''}`);
    }

    await charge('new-ad', diff.newAds.length);
    summary.charged = charged;
    return { summary, records, notifications };
}
