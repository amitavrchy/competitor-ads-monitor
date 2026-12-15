import type { FetchLike, Sleep } from '../http.js';
import type { Ad, SourceName } from '../types.js';

export interface SourceLogger {
    info(msg: string): void;
    warning(msg: string): void;
    debug?(msg: string): void;
}

export interface FetchAdsOptions {
    regions: string[];
    maxAds: number;
    mockMode: boolean;
    /** Injected clock for deterministic fixtures/tests. */
    now: Date;
    /**
     * HTTP client for live scraping (throttled, retrying, proxied — see `createHttpClient`).
     * Tests inject a fake that serves saved fixtures. Defaults to global fetch.
     */
    fetch?: FetchLike;
    /** Open per-ad detail data (Google creative details + preview, LinkedIn detail pages). Default true. */
    fetchDetails?: boolean;
    /** Parallel detail requests per target (each host is still throttled). Default 3. */
    detailConcurrency?: number;
    log?: SourceLogger;
    sleep?: Sleep;
}

export interface FetchAdsResult {
    ads: Ad[];
    /**
     * False when the listing was cut off by `maxAds` while more pages existed. The pipeline then
     * skips removal detection for this scope (unseen ads may simply be beyond the cap).
     */
    complete: boolean;
    /** Free-text notes for the run log (e.g. how a name was resolved). */
    notes?: string[];
}

/**
 * Every ad library is wrapped in an adapter that returns normalized `Ad`s.
 * Adapters must THROW on hard failure (so the pipeline will NOT mark that
 * target's previously-seen ads as removed). Never return `[]` to mean "failed".
 */
export interface SourceAdapter {
    readonly name: SourceName;
    /** Public URL a human can open to see this target's ads. */
    buildSearchUrl(target: string, region: string): string;
    /** Return a reason string when the adapter can't handle this target at all (it's then skipped, not failed). */
    unsupportedReason?(target: string): string | undefined;
    fetchAds(target: string, opts: FetchAdsOptions): Promise<Ad[] | FetchAdsResult>;
}

export function normalizeFetchResult(result: Ad[] | FetchAdsResult): FetchAdsResult {
    return Array.isArray(result) ? { ads: result, complete: true } : result;
}

export function makeAdId(source: SourceName, sourceAdId: string): string {
    return `${source}:${sourceAdId}`;
}

/** Heuristic: does the target look like a domain (vs. advertiser name/ID)? */
export function looksLikeDomain(target: string): boolean {
    return /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/.*)?$/i.test(target.trim());
}

export function toBareDomain(target: string): string {
    return target
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/^www\./i, '')
        .replace(/\/.*$/, '')
        .toLowerCase();
}

/** Seconds-since-epoch string (Google RPC timestamps) → ISO string. */
export function epochSecondsToIso(value: unknown): string | undefined {
    const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return new Date(n * 1000).toISOString();
}
