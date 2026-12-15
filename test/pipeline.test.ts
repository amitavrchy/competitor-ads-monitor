import { describe, expect, it } from 'vitest';
import { parseInput } from '../src/input.js';
import { runMonitor } from '../src/pipeline.js';
import { MemoryStateStore } from '../src/state.js';

describe('runMonitor (mock mode, no network)', () => {
    it('baselines on first run, then reports only the new daily ad', async () => {
        const input = parseInput({ targets: ['acme.com'], sources: ['google', 'linkedin'], mockMode: true, webhookUrl: 'https://hook.test', notifyOnRemoved: true }, {});
        const store = new MemoryStateStore();
        const posted: unknown[] = [];
        const fetchImpl = async (_url: string, init?: RequestInit) => {
            posted.push(JSON.parse(String(init?.body)));
            return new Response('ok');
        };

        const run1 = await runMonitor(input, { stateStore: store, fetchImpl, now: new Date('2026-12-14T06:00:00Z') });
        expect(run1.summary.isFirstRun).toBe(true);
        expect(run1.summary.totals.new).toBe(8);
        expect(run1.notifications).toEqual([]); // baseline: no alerts
        expect(run1.records.every((r) => r.landingPage?.hash)).toBe(true);

        const run2 = await runMonitor(input, { stateStore: store, fetchImpl, now: new Date('2026-12-15T06:00:00Z') });
        expect(run2.summary.totals).toMatchObject({ new: 2, removed: 2, unchanged: 6 });
        expect(run2.records.map((r) => r.changeType).sort()).toEqual(['new', 'new', 'removed', 'removed']);
        expect(posted).toHaveLength(1);
    });

    it('records failures without marking ads removed', async () => {
        const input = parseInput({ targets: ['acme.com'], sources: ['google'], mockMode: true, snapshotLandingPages: false }, {});
        const store = new MemoryStateStore();
        await runMonitor(input, { stateStore: store, now: new Date('2026-12-14T06:00:00Z') });
        const broken = {
            google: { name: 'google' as const, buildSearchUrl: () => '', fetchAds: async () => Promise.reject(new Error('blocked')) },
            linkedin: { name: 'linkedin' as const, buildSearchUrl: () => '', fetchAds: async () => [] },
        };
        const run2 = await runMonitor(input, { stateStore: store, adapters: broken, now: new Date('2026-12-15T06:00:00Z') });
        expect(run2.summary.failures).toHaveLength(1);
        expect(run2.summary.totals.removed).toBe(0);
    });

    it('charges pay-per-event hooks and survives charge failures', async () => {
        const input = parseInput({ targets: ['acme.com'], sources: ['google'], mockMode: true }, {});
        const charges: Array<[string, number]> = [];
        const r = await runMonitor(input, {
            stateStore: new MemoryStateStore(),
            now: new Date('2026-12-14T06:00:00Z'),
            charge: async (e, n) => {
                if (e === 'new-ad') throw new Error('limit');
                charges.push([e, n]);
            },
        });
        expect(charges).toContainEqual(['target-monitored', 1]);
        expect(charges.find(([e]) => e === 'landing-page-snapshot')![1]).toBeGreaterThan(0);
        expect(r.summary.charged['new-ad']).toBeUndefined();
    });

    it('treats capped listings as incomplete (no removals) and skips unsupported targets', async () => {
        const input = parseInput({ targets: ['acme.com'], sources: ['google', 'linkedin'], mockMode: true, snapshotLandingPages: false }, {});
        const store = new MemoryStateStore();
        await runMonitor(input, { stateStore: store, now: new Date('2026-12-14T06:00:00Z') });
        const capped = {
            google: { name: 'google' as const, buildSearchUrl: () => '', fetchAds: async () => ({ ads: [], complete: false }) },
            linkedin: { name: 'linkedin' as const, buildSearchUrl: () => '', unsupportedReason: () => 'nope', fetchAds: async () => ({ ads: [], complete: true }) },
        };
        const r = await runMonitor(input, { stateStore: store, adapters: capped, now: new Date('2026-12-15T06:00:00Z') });
        expect(r.summary.incompleteScopes).toHaveLength(1);
        expect(r.summary.skipped).toEqual([{ source: 'linkedin', target: 'acme.com', reason: 'nope' }]);
        expect(r.summary.totals.removed).toBe(0);
    });
});
