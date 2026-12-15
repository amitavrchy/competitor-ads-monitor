import { describe, expect, it } from 'vitest';
import { notifyAll } from '../src/notify/index.js';
import { buildSlackPayload, escapeSlack, SLACK_MAX_AD_BLOCKS } from '../src/notify/slack.js';
import { buildWebhookPayload, WEBHOOK_EVENT } from '../src/notify/webhook.js';
import type { NotificationBatch } from '../src/notify/types.js';
import type { AdChange, RunSummary } from '../src/types.js';
import { makeAd } from './helpers.js';

const summary: RunSummary = {
    runStartedAt: '2026-12-15T06:00:00.000Z',
    stateKey: 'agency-client-a',
    targets: ['acme.com'],
    sources: ['google'],
    totals: { seen: 3, new: 1, changed: 1, removed: 1, unchanged: 0 },
    failures: [],
    incompleteScopes: [],
    skipped: [],
    charged: {},
    isFirstRun: false,
};

const changes: AdChange[] = [
    { changeType: 'new', ad: makeAd({ headline: 'Save <50%> & more' }) },
    { changeType: 'changed', ad: makeAd({ id: 'google:x' }), changedFields: ['landingPage'] },
    {
        changeType: 'removed',
        previous: {
            id: 'google:gone',
            source: 'google',
            target: 'acme.com',
            advertiserName: 'Acme Inc',
            headline: 'Old ad',
            fingerprint: 'f',
            firstSeenAt: 'a',
            lastSeenAt: 'b',
        },
    },
];
const batch: NotificationBatch = { summary, changes };

describe('slack payload', () => {
    it('has a headline with counts and one section per change', () => {
        const p = buildSlackPayload(batch);
        expect(p.text).toBe('Competitor ads: 1 new, 1 changed, 1 removed');
        const sections = p.blocks.filter((b) => (b as { type: string }).type === 'section');
        expect(sections).toHaveLength(3);
        const first = JSON.stringify(sections[0]);
        expect(first).toContain('NEW');
        expect(first).toContain('Save &lt;50%&gt; &amp; more');
        expect(JSON.stringify(sections[1])).toContain('changed: landingPage');
        expect(JSON.stringify(sections[2])).toContain('Old ad');
    });

    it('caps blocks and adds an overflow note', () => {
        const many = Array.from({ length: SLACK_MAX_AD_BLOCKS + 5 }, (_, i): AdChange => ({ changeType: 'new', ad: makeAd({ id: `g:${i}` }) }));
        const p = buildSlackPayload({ summary, changes: many });
        expect(p.blocks.length).toBeLessThanOrEqual(50);
        expect(JSON.stringify(p.blocks)).toContain('and 5 more');
    });

    it('escapes mrkdwn', () => {
        expect(escapeSlack('<a> & <b>')).toBe('&lt;a&gt; &amp; &lt;b&gt;');
    });
});

describe('webhook payload', () => {
    it('is a flat, versioned JSON document', () => {
        const p = buildWebhookPayload(batch);
        expect(p.event).toBe(WEBHOOK_EVENT);
        expect(p.schemaVersion).toBe(1);
        expect(p.stateKey).toBe('agency-client-a');
        expect(p.changes.map((c) => c.changeType)).toEqual(['new', 'changed', 'removed']);
        expect(p.changes[2]).toMatchObject({ id: 'google:gone', headline: 'Old ad' });
    });
});

describe('notifyAll', () => {
    it('posts to every configured channel with a fake fetch', async () => {
        const calls: string[] = [];
        const fakeFetch = async (url: string) => {
            calls.push(url);
            return new Response('ok', { status: 200 });
        };
        const res = await notifyAll({ slackWebhookUrl: 'https://slack.test/hook', webhookUrl: 'https://hook.test' }, batch, fakeFetch);
        expect(calls.sort()).toEqual(['https://hook.test', 'https://slack.test/hook']);
        expect(res.every((r) => r.ok)).toBe(true);
    });

    it('does nothing when there are no changes', async () => {
        const res = await notifyAll({ webhookUrl: 'https://hook.test' }, { summary, changes: [] }, async () => {
            throw new Error('should not be called');
        });
        expect(res).toEqual([]);
    });
});
