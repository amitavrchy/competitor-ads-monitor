import { Impit } from 'impit';

/** Minimal fetch signature used everywhere so tests can inject fakes (no network in tests). */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const BROWSER_USER_AGENT =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Thrown when a request still fails after all retries. Adapters let it propagate so the scope is marked failed. */
export class HttpError extends Error {
    constructor(
        message: string,
        readonly status?: number,
        readonly url?: string,
    ) {
        super(message);
        this.name = 'HttpError';
    }
}

/**
 * Statuses worth retrying: rate limits, server errors and LinkedIn's anti-bot "999".
 * Other 4xx are permanent and returned to the caller as-is.
 */
export function isRetryableStatus(status: number): boolean {
    return status === 429 || status === 408 || status === 999 || status >= 500;
}

/** Google answers rate-limited clients with a redirect to its /sorry CAPTCHA page. */
export function isBlockedResponse(res: Response): boolean {
    if (isRetryableStatus(res.status)) return true;
    const url = res.url || '';
    if (/google\.com\/sorry\//.test(url)) return true;
    const location = res.headers.get('location') ?? '';
    if (/google\.com\/sorry\//.test(location)) return true;
    // LinkedIn sends logged-out bots to the auth wall instead of the page.
    if (/linkedin\.com\/(authwall|checkpoint|uas\/login)/.test(url)) return true;
    return false;
}

/** Parse Retry-After (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
    if (!value) return undefined;
    const secs = Number(value);
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
    const date = Date.parse(value);
    return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export interface RetryOptions {
    /** Extra attempts after the first one. */
    retries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    /** Per-attempt timeout. */
    timeoutMs?: number;
    sleep?: Sleep;
    /** Decide whether a response should be retried. Default: {@link isBlockedResponse}. */
    shouldRetry?: (res: Response) => boolean;
    onRetry?: (info: { attempt: number; delayMs: number; reason: string; url: string }) => void;
    /** Deterministic jitter for tests. */
    random?: () => number;
}

export function backoffDelay(attempt: number, base: number, max: number, random: () => number = Math.random): number {
    const exp = base * 2 ** attempt;
    // "Equal jitter": half fixed, half random, so retries from parallel workers spread out.
    return Math.min(max, Math.round(exp / 2 + (random() * exp) / 2));
}

/**
 * fetch with retries + exponential backoff for network errors, timeouts, 429/5xx/999 and
 * Google's /sorry redirect. The final response is returned even if it's a non-2xx (caller
 * decides); only exhausted network errors throw.
 */
export async function fetchWithRetry(fetchImpl: FetchLike, url: string, init: RequestInit = {}, opts: RetryOptions = {}): Promise<Response> {
    const retries = opts.retries ?? 3;
    const base = opts.baseDelayMs ?? 1000;
    const max = opts.maxDelayMs ?? 30_000;
    const sleep = opts.sleep ?? realSleep;
    const shouldRetry = opts.shouldRetry ?? isBlockedResponse;
    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt++) {
        let res: Response | undefined;
        try {
            const signal = opts.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : init.signal;
            res = await fetchImpl(url, { ...init, signal: signal ?? undefined });
        } catch (err) {
            lastError = err;
            if (attempt === retries) break;
            const delayMs = backoffDelay(attempt, base, max, opts.random);
            opts.onRetry?.({ attempt: attempt + 1, delayMs, reason: err instanceof Error ? err.message : String(err), url });
            await sleep(delayMs);
            continue;
        }
        if (!shouldRetry(res) || attempt === retries) return res;
        const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
        const delayMs = Math.min(max, retryAfter ?? backoffDelay(attempt, base, max, opts.random));
        opts.onRetry?.({ attempt: attempt + 1, delayMs, reason: `HTTP ${res.status}${res.url && res.url !== url ? ` → ${res.url}` : ''}`, url });
        await res.body?.cancel().catch(() => undefined);
        await sleep(delayMs);
    }
    throw new HttpError(`Request failed after ${retries + 1} attempt(s): ${lastError instanceof Error ? lastError.message : String(lastError)}`, undefined, url);
}

/**
 * Polite per-host rate limiter: guarantees at least `intervalMs` (+ jitter) between
 * request *starts* to the same host, regardless of concurrency.
 */
export class HostThrottle {
    private readonly next = new Map<string, number>();
    constructor(
        private readonly intervalFor: (host: string) => number,
        private readonly sleep: Sleep = realSleep,
        private readonly now: () => number = Date.now,
        private readonly random: () => number = Math.random,
    ) {}

    async wait(url: string): Promise<void> {
        let host: string;
        try {
            host = new URL(url).host;
        } catch {
            return;
        }
        const interval = this.intervalFor(host);
        if (interval <= 0) return;
        const t = this.now();
        const slot = Math.max(t, this.next.get(host) ?? 0);
        // Reserve the slot synchronously so concurrent callers queue up behind each other.
        this.next.set(host, slot + interval + Math.round(this.random() * interval * 0.3));
        if (slot > t) await this.sleep(slot - t);
    }
}

/** Returns a proxy URL per request (rotating) or undefined for a direct connection. */
export type ProxyUrlProvider = () => Promise<string | undefined>;

export interface HttpClientOptions {
    proxyUrl?: ProxyUrlProvider;
    /** Minimum spacing between requests to one host. Function form allows per-host overrides. */
    hostIntervalMs?: number | ((host: string) => number);
    retry?: RetryOptions;
    /** Underlying fetch (default: impit with Chrome impersonation + optional proxy). */
    baseFetch?: FetchLike;
    sleep?: Sleep;
    log?: { debug?(msg: string): void; warning(msg: string): void };
}

const DIRECT = '<direct>';
const clients = new Map<string, Impit>();
/**
 * One impit client per proxy URL. impit impersonates Chrome's TLS/HTTP2 fingerprint: Google's
 * Transparency Center answers Node/undici/curl with a /sorry CAPTCHA redirect once it has
 * flagged an IP, while browser-fingerprinted requests from the same IP still get data.
 */
function impitFor(proxyUrl: string | undefined): Impit {
    const key = proxyUrl ?? DIRECT;
    let client = clients.get(key);
    if (!client) {
        if (clients.size > 50) clients.clear();
        client = new Impit({ browser: 'chrome', proxyUrl, followRedirects: true, maxRedirects: 10 });
        clients.set(key, client);
    }
    return client;
}

export const impitFetch =
    (proxyUrl?: ProxyUrlProvider): FetchLike =>
    async (url, init) => {
        const client = impitFor(await proxyUrl?.());
        const { method, headers, body, signal, redirect } = init ?? {};
        return (await client.fetch(url, {
            method: method as never,
            headers: headers as never,
            body: body as never,
            signal: signal ?? undefined,
            redirect,
        })) as unknown as Response;
    };

/**
 * Build the fetch used for all outgoing scraping traffic (sources + landing pages):
 * per-host throttling → retry/backoff → optional rotating proxy. Notifications don't use it.
 */
export function createHttpClient(opts: HttpClientOptions = {}): FetchLike {
    const sleep = opts.sleep ?? realSleep;
    const interval = opts.hostIntervalMs ?? 0;
    const throttle = new HostThrottle(typeof interval === 'function' ? interval : () => interval, sleep);
    const base: FetchLike = opts.baseFetch ?? impitFetch(opts.proxyUrl);

    return async (url, init) => {
        const throttled: FetchLike = async (u, i) => {
            await throttle.wait(u);
            return base(u, i);
        };
        return fetchWithRetry(throttled, url, init, {
            timeoutMs: 30_000,
            sleep,
            onRetry: ({ attempt, delayMs, reason }) => opts.log?.warning(`Retry ${attempt} for ${shortUrl(url)} in ${delayMs} ms (${reason})`),
            ...opts.retry,
        });
    };
}

export function shortUrl(url: string, max = 120): string {
    return url.length > max ? `${url.slice(0, max - 1)}…` : url;
}

/** Map over items with bounded concurrency, preserving order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let i = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
        while (i < items.length) {
            const idx = i++;
            out[idx] = await fn(items[idx]!, idx);
        }
    });
    await Promise.all(workers);
    return out;
}
