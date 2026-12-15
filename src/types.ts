/**
 * Shared domain types. Every source adapter normalizes into `Ad`.
 */

export type SourceName = 'google' | 'linkedin';

export const SOURCE_NAMES: readonly SourceName[] = ['google', 'linkedin'] as const;

export type AdFormat = 'text' | 'image' | 'video' | 'carousel' | 'document' | 'unknown';

/** Text snapshot of the landing page an ad points to. */
export interface LandingPageSnapshot {
    url: string;
    finalUrl?: string;
    fetchedAt: string;
    status?: number;
    title: string;
    metaDescription: string;
    headings: string[];
    /** Visible body text, whitespace-collapsed and truncated. */
    text: string;
    /** sha256 of the normalized title + meta + headings + text. */
    hash: string;
    error?: string;
}

/** Normalized ad record shared by all sources. */
export interface Ad {
    /** Stable id: `${source}:${sourceAdId}`. */
    id: string;
    source: SourceName;
    sourceAdId: string;
    /** The advertiser / domain / company from the input that produced this ad. */
    target: string;
    advertiserName: string;
    advertiserId?: string;
    format: AdFormat;
    headline?: string;
    body?: string;
    callToAction?: string;
    landingPageUrl?: string;
    mediaUrls: string[];
    regions: string[];
    firstShownAt?: string;
    lastShownAt?: string;
    /** Public URL to view the ad in the source library. */
    adLibraryUrl?: string;
    scrapedAt: string;
    landingPage?: LandingPageSnapshot;
}

export type ChangeType = 'new' | 'changed' | 'removed' | 'unchanged';

/** What we persist about each ad between runs. */
export interface StoredAdState {
    id: string;
    source: SourceName;
    target: string;
    advertiserName: string;
    headline?: string;
    landingPageUrl?: string;
    adLibraryUrl?: string;
    /** Hash of creative fields (see diff.ts `creativeFingerprint`). */
    fingerprint: string;
    landingPageHash?: string;
    firstSeenAt: string;
    lastSeenAt: string;
}

export interface MonitorState {
    version: 1;
    updatedAt: string;
    ads: Record<string, StoredAdState>;
}

export interface AdChange {
    changeType: Exclude<ChangeType, 'unchanged'>;
    ad?: Ad;
    previous?: StoredAdState;
    /** For `changed`: which aspects changed. */
    changedFields?: Array<'creative' | 'landingPage'>;
}

export interface RunSummary {
    runStartedAt: string;
    stateKey: string;
    targets: string[];
    sources: SourceName[];
    totals: { seen: number; new: number; changed: number; removed: number; unchanged: number };
    /** Targets/sources that failed; removals are NOT computed for these. */
    failures: Array<{ source: SourceName; target: string; error: string }>;
    isFirstRun: boolean;
}
