import type { AdChange, RunSummary } from '../types.js';

export interface NotificationBatch {
    summary: RunSummary;
    /** Already filtered to what the user wants to be notified about. */
    changes: AdChange[];
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SendResult {
    channel: 'slack' | 'webhook';
    ok: boolean;
    status?: number;
    error?: string;
}

export async function postJson(url: string, body: unknown, fetchImpl: FetchLike, channel: SendResult['channel']): Promise<SendResult> {
    try {
        const res = await fetchImpl(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15_000),
        });
        return { channel, ok: res.ok, status: res.status, error: res.ok ? undefined : await res.text().catch(() => undefined) };
    } catch (err) {
        // TODO: retry with backoff for 429/5xx.
        return { channel, ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}
