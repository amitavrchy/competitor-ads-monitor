import type { Ad, SourceName } from '../types.js';

export interface FetchAdsOptions {
    regions: string[];
    maxAds: number;
    mockMode: boolean;
    /** Injected clock for deterministic fixtures/tests. */
    now: Date;
}

/**
 * Every ad library is wrapped in an adapter that returns normalized `Ad`s.
 * Adapters must throw on hard failure (so the pipeline will NOT mark that
 * target's previously-seen ads as removed).
 */
export interface SourceAdapter {
    readonly name: SourceName;
    /** Public URL a human can open to see this target's ads. */
    buildSearchUrl(target: string, region: string): string;
    fetchAds(target: string, opts: FetchAdsOptions): Promise<Ad[]>;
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
