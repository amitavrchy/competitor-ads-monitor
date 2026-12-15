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
    /** True when the text came from a Playwright-rendered page (plain HTML had no body text). */
    rendered?: boolean;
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
    /** URL shown on the ad (Google text ads), e.g. "www.hubspot.com/crm". */
    displayUrl?: string;
    /**
     * True when `landingPageUrl` was inferred (Google text ads expose only a display URL, so the
     * landing page is taken as its host) instead of read from the ad's real click-through URL.
     */
    landingPageUrlInferred?: boolean;
    /** Source-native preview (Google: signed preview script URL; volatile, not part of the fingerprint). */
    previewUrl?: string;
    /** "Paid for by" entity (LinkedIn). */
    paidBy?: string;
    /** Total impressions bucket as shown by the source, e.g. "< 1k", "1k-5k" (LinkedIn). */
    impressions?: string;
    /** Share of impressions per country (LinkedIn, mostly for ads served in the EU). */
    impressionsByCountry?: Array<{ country: string; region?: string; percent: number }>;
    /** Targeting parameters as shown by the source, e.g. { Location: "Targeting includes United States, …" } (LinkedIn). */
    targeting?: Record<string, string>;
    /**
     * Set when per-ad detail enrichment failed this run. The diff then keeps the previous
     * fingerprint instead of reporting a spurious "changed".
     */
    detailsIncomplete?: boolean;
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
    /**
     * Scopes fetched only partially (hit maxAdsPerTarget with more pages available). New ads
     * are reported, but removals are NOT computed for these (unseen ads may just be on later pages).
     */
    incompleteScopes: Array<{ source: SourceName; target: string; reason: string }>;
    /** (source, target) pairs a source can't handle (e.g. a `keyword:` target on Google). */
    skipped: Array<{ source: SourceName; target: string; reason: string }>;
    /** Pay-per-event charges made this run (event name → count). Empty when not on PPE. */
    charged: Record<string, number>;
    isFirstRun: boolean;
}
