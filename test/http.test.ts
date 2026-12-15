import { describe, expect, it } from 'vitest';
import { backoffDelay, fetchWithRetry, HostThrottle, parseRetryAfter, createHttpClient } from '../src/http.js';

const noSleep = async () => undefined;

describe('fetchWithRetry', () => {
    it('retries 429/5xx and network errors with growing delays, then succeeds', async () => {
        const seq: Array<Response | Error> = [new Response('', { status: 503 }), new Error('ECONNRESET'), new Response('ok', { status: 200 })];
        const delays: number[] = [];
        const res = await fetchWithRetry(async () => {
            const n = seq.shift()!;
            if (n instanceof Error) throw n;
            return n;
        }, 'https://x.test', {}, { sleep: async (ms) => void delays.push(ms), random: () => 0, baseDelayMs: 100 });
        expect(res.status).toBe(200);
        expect(delays).toEqual([50, 100]);
    });
    it('honours Retry-After and returns the last response when retries run out', async () => {
        const delays: number[] = [];
        const res = await fetchWithRetry(async () => new Response('', { status: 429, headers: { 'retry-after': '2' } }), 'https://x.test', {}, { retries: 1, sleep: async (ms) => void delays.push(ms) });
        expect(res.status).toBe(429);
        expect(delays).toEqual([2000]);
    });
    it('does not retry permanent 4xx', async () => {
        let calls = 0;
        const res = await fetchWithRetry(async () => (calls++, new Response('', { status: 404 })), 'https://x.test', {}, { sleep: noSleep });
        expect(res.status).toBe(404);
        expect(calls).toBe(1);
    });
    it('throws HttpError after exhausting network errors', async () => {
        await expect(fetchWithRetry(async () => Promise.reject(new Error('down')), 'https://x.test', {}, { retries: 2, sleep: noSleep })).rejects.toThrow(/3 attempt/);
    });
    it('treats the Google /sorry redirect as blocked', async () => {
        let calls = 0;
        const blocked = () => {
            const r = new Response('', { status: 200 });
            Object.defineProperty(r, 'url', { value: 'https://www.google.com/sorry/index' });
            return r;
        };
        await fetchWithRetry(async () => (calls++, blocked()), 'https://x.test', {}, { retries: 2, sleep: noSleep });
        expect(calls).toBe(3);
    });
});

describe('helpers', () => {
    it('parses Retry-After and caps backoff', () => {
        expect(parseRetryAfter('3')).toBe(3000);
        expect(parseRetryAfter(null)).toBeUndefined();
        expect(backoffDelay(10, 1000, 5000, () => 1)).toBe(5000);
    });
    it('throttles requests per host, not across hosts', async () => {
        let t = 0;
        const slept: number[] = [];
        const th = new HostThrottle(() => 1000, async (ms) => void slept.push(ms), () => t, () => 0);
        await th.wait('https://a.test/1');
        await th.wait('https://a.test/2');
        await th.wait('https://b.test/1');
        expect(slept).toEqual([1000]);
    });
    it('createHttpClient wires throttle + retry around the base fetch', async () => {
        let calls = 0;
        const client = createHttpClient({
            baseFetch: async () => (++calls < 2 ? new Response('', { status: 500 }) : new Response('fine')),
            sleep: noSleep,
        });
        expect(await (await client('https://a.test')).text()).toBe('fine');
        expect(calls).toBe(2);
    });
});
