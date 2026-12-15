import { fetchWithRetry, type Sleep } from '../http.js';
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
    /** HTTP attempts made (1 = no retry needed). */
    attempts?: number;
    error?: string;
}

export interface PostOptions {
    /** Retries after the first attempt for network errors, 429 and 5xx. Default 3. */
    retries?: number;
    baseDelayMs?: number;
    sleep?: Sleep;
}

/** POST JSON with retry + exponential backoff (honours Retry-After). Never throws. */
export async function postJson(
    url: string,
    body: unknown,
    fetchImpl: FetchLike,
    channel: SendResult['channel'],
    opts: PostOptions = {},
): Promise<SendResult> {
    let attempts = 0;
    try {
        const res = await fetchWithRetry(
            (u, i) => {
                attempts++;
                return fetchImpl(u, i);
            },
            url,
            { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
            {
                retries: opts.retries ?? 3,
                baseDelayMs: opts.baseDelayMs ?? 1000,
                sleep: opts.sleep,
                timeoutMs: 15_000,
                shouldRetry: (r) => r.status === 429 || r.status >= 500,
            },
        );
        return { channel, ok: res.ok, status: res.status, attempts, error: res.ok ? undefined : await res.text().catch(() => undefined) };
    } catch (err) {
        return { channel, ok: false, attempts, error: err instanceof Error ? err.message : String(err) };
    }
}
