import { describe, expect, it } from 'vitest';
import { creativeFingerprint, diffAds, scopeKey } from '../src/diff.js';
import { makeAd } from './helpers.js';

const t1 = new Date('2026-12-14T06:00:00Z');
const t2 = new Date('2026-12-15T06:00:00Z');
const scopes = new Set([scopeKey('google', 'acme.com')]);

describe('creativeFingerprint', () => {
    it('ignores volatile fields and whitespace', () => {
        const a = makeAd();
        const b = makeAd({ scrapedAt: 'later', lastShownAt: '2026-12-31', headline: '  Acme —   best widgets ' });
        expect(creativeFingerprint(a)).toBe(creativeFingerprint(b));
    });
    it('changes when creative changes', () => {
        expect(creativeFingerprint(makeAd())).not.toBe(creativeFingerprint(makeAd({ body: 'Buy today' })));
    });
});

describe('diffAds', () => {
    it('marks everything new on first run', () => {
        const res = diffAds(null, [makeAd(), makeAd({ id: 'google:def', sourceAdId: 'def' })], scopes, t1);
        expect(res.newAds).toHaveLength(2);
        expect(res.removed).toHaveLength(0);
        expect(Object.keys(res.nextState.ads)).toHaveLength(2);
        expect(res.nextState.ads['google:abc']!.firstSeenAt).toBe(t1.toISOString());
    });

    it('detects new, unchanged, changed and removed ads', () => {
        const first = diffAds(null, [makeAd(), makeAd({ id: 'google:old', sourceAdId: 'old' }), makeAd({ id: 'google:edit', sourceAdId: 'edit' })], scopes, t1);
        const res = diffAds(
            first.nextState,
            [makeAd(), makeAd({ id: 'google:edit', sourceAdId: 'edit', headline: 'New headline' }), makeAd({ id: 'google:fresh', sourceAdId: 'fresh' })],
            scopes,
            t2,
        );
        expect(res.newAds.map((c) => c.ad!.id)).toEqual(['google:fresh']);
        expect(res.unchanged.map((a) => a.id)).toEqual(['google:abc']);
        expect(res.changed.map((c) => [c.ad!.id, c.changedFields])).toEqual([['google:edit', ['creative']]]);
        expect(res.removed.map((c) => c.previous!.id)).toEqual(['google:old']);
        expect(res.nextState.ads['google:old']).toBeUndefined();
        expect(res.nextState.ads['google:abc']!.firstSeenAt).toBe(t1.toISOString());
        expect(res.nextState.ads['google:abc']!.lastSeenAt).toBe(t2.toISOString());
    });

    it('detects landing page changes via snapshot hash', () => {
        const snap = (hash: string) => ({ url: 'u', fetchedAt: 'x', title: '', metaDescription: '', headings: [], text: '', hash });
        const first = diffAds(null, [makeAd({ landingPage: snap('h1') })], scopes, t1);
        const res = diffAds(first.nextState, [makeAd({ landingPage: snap('h2') })], scopes, t2);
        expect(res.changed[0]!.changedFields).toEqual(['landingPage']);
    });

    it('does not report removals for failed scopes and carries their state forward', () => {
        const first = diffAds(null, [makeAd()], scopes, t1);
        const res = diffAds(first.nextState, [], new Set(), t2);
        expect(res.removed).toHaveLength(0);
        expect(res.nextState.ads['google:abc']).toEqual(first.nextState.ads['google:abc']);
    });

    it('de-duplicates ads seen in multiple regions', () => {
        const res = diffAds(null, [makeAd(), makeAd()], scopes, t1);
        expect(res.newAds).toHaveLength(1);
    });
});

describe('diffAds with incomplete details', () => {
    it('keeps the previous fingerprint when detail enrichment failed (no spurious "changed")', () => {
        const now = new Date('2026-12-15T00:00:00Z');
        const full = makeAd({ headline: 'Real headline', body: 'Real body' });
        const first = diffAds(null, [full], new Set([scopeKey(full.source, full.target)]), now);
        const degraded = { ...full, headline: undefined, body: undefined, detailsIncomplete: true };
        const second = diffAds(first.nextState, [degraded], new Set([scopeKey(full.source, full.target)]), now);
        expect(second.changed).toHaveLength(0);
        expect(second.unchanged).toHaveLength(1);
    });
});

