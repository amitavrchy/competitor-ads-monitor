import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { notifyAll } from '../src/notify/index.js';
import type { NotificationBatch } from '../src/notify/types.js';
import { makeAd } from './helpers.js';

interface Hit { path: string; body: any }

/** Local mock Slack/webhook receiver. `failFirst` maps path → number of initial failing statuses. */
async function startServer(failFirst: Record<string, number[]> = {}): Promise<{ url: string; hits: Hit[]; server: Server }> {
    const hits: Hit[] = [];
    const server = createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
            hits.push({ path: req.url!, body: JSON.parse(raw) });
            const status = failFirst[req.url!]?.shift();
            if (status) {
                res.writeHead(status, status === 429 ? { 'retry-after': '0' } : {});
                return res.end('nope');
            }
            res.writeHead(200).end('ok');
        });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits, server };
}

const batch: NotificationBatch = {
    summary: {
        runStartedAt: '2026-12-15T06:00:00.000Z', stateKey: 'k', targets: ['acme.com'], sources: ['google'],
        totals: { seen: 1, new: 1, changed: 0, removed: 0, unchanged: 0 }, failures: [], incompleteScopes: [], skipped: [], charged: {}, isFirstRun: false,
    },
    changes: [{ changeType: 'new', ad: makeAd({ headline: 'Hello' }) }],
};

describe('notifications against a local HTTP server', () => {
    it('delivers Slack and webhook payloads', async () => {
        const s = await startServer();
        const results = await notifyAll({ slackWebhookUrl: `${s.url}/slack`, webhookUrl: `${s.url}/hook` }, batch, fetch, { baseDelayMs: 1 });
        s.server.close();
        expect(results.map((r) => r.ok)).toEqual([true, true]);
        const slack = s.hits.find((h) => h.path === '/slack')!;
        const hook = s.hits.find((h) => h.path === '/hook')!;
        expect(slack.body.blocks.length).toBeGreaterThan(0);
        expect(hook.body).toMatchObject({ event: 'competitor-ads-monitor.changes', schemaVersion: 1, stateKey: 'k' });
        expect(hook.body.changes[0]).toMatchObject({ changeType: 'new', headline: 'Hello' });
    });

    it('retries 429/5xx with backoff then succeeds', async () => {
        const s = await startServer({ '/hook': [429, 503] });
        const [r] = await notifyAll({ webhookUrl: `${s.url}/hook` }, batch, fetch, { baseDelayMs: 1 });
        s.server.close();
        expect(r).toMatchObject({ ok: true, status: 200, attempts: 3 });
        expect(s.hits).toHaveLength(3);
    });

    it('does not retry 4xx client errors and reports failure without throwing', async () => {
        const s = await startServer({ '/hook': [400, 400] });
        const [r] = await notifyAll({ webhookUrl: `${s.url}/hook` }, batch, fetch, { baseDelayMs: 1 });
        s.server.close();
        expect(r).toMatchObject({ ok: false, status: 400, attempts: 1 });
    });

    it('gives up after the retry budget', async () => {
        const s = await startServer({ '/hook': [500, 500, 500, 500, 500] });
        const [r] = await notifyAll({ webhookUrl: `${s.url}/hook` }, batch, fetch, { baseDelayMs: 1, retries: 2 });
        s.server.close();
        expect(r).toMatchObject({ ok: false, status: 500, attempts: 3 });
    });
});
