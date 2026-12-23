import { mockAds } from '../fixtures/mock-ads.js';
import { HttpError, mapLimit, type FetchLike } from '../http.js';
import { compactName, deriveCompanyName, parseTarget } from '../targets.js';
import type { Ad } from '../types.js';
import { regionToGoogleCriterion } from './geo.js';
import {
    GOOGLE_BASE,
    GOOGLE_PAGE_SIZE,
    GOOGLE_RPC_BASE,
    buildCreativeDetailRequest,
    buildSearchCreativesRequest,
    buildSuggestionsRequest,
    encodeRpcBody,
    googleAdLibraryUrl,
    googleFormat,
    landingFromDisplayUrl,
    parseCreativeDetail,
    parsePreviewContent,
    parseSearchCreatives,
    parseSuggestions,
    pickAdvertisers,
    type GoogleCreativeDetail,
    type GoogleCreativeSummary,
    type GoogleCriteria,
    type GooglePreviewContent,
} from './google-parse.js';
import { makeAdId, type FetchAdsOptions, type FetchAdsResult, type SourceAdapter, type SourceLogger } from './types.js';

const RPC_HEADERS = {
    accept: '*/*',
    'accept-language': 'en-US,en;q=0.9',
    'content-type': 'application/x-www-form-urlencoded',
    origin: GOOGLE_BASE,
    referer: `${GOOGLE_BASE}/`,
    'x-same-domain': '1',
};

const BLOCKED_HINT =
    'Google is rate-limiting this IP (redirect to google.com/sorry). Enable Apify Proxy (RESIDENTIAL recommended) or reduce targets/maxAdsPerTarget.';

/** Call one Transparency Center RPC and parse its JSON. Throws on any failure. */
export async function googleRpc(fetchImpl: FetchLike, method: string, request: unknown): Promise<unknown> {
    const url = `${GOOGLE_RPC_BASE}/${method}?authuser=`;
    const res = await fetchImpl(url, { method: 'POST', headers: RPC_HEADERS, body: encodeRpcBody(request) });
    const text = await res.text();
    if (/google\.com\/sorry\//.test(res.url) || /google\.com\/sorry\//.test(text.slice(0, 2000))) throw new HttpError(`${method}: ${BLOCKED_HINT}`, res.status, url);
    if (!res.ok) throw new HttpError(`${method}: HTTP ${res.status}`, res.status, url);
    try {
        return JSON.parse(text);
    } catch {
        throw new HttpError(`${method}: response was not JSON (${text.slice(0, 80).replace(/\s+/g, ' ')}…)`, res.status, url);
    }
}

export interface ResolvedGoogleTarget {
    criteria: GoogleCriteria;
    note: string;
}

/**
 * Turn a target into SearchCreatives criteria. Precedence:
 *  1. explicit `AR…` advertiser IDs
 *  2. `domain:x.com` → raw domain search (all advertisers pointing at that domain)
 *  3. a name, or the name derived from a bare domain ("hubspot.com" → "hubspot") → the brand's own
 *     advertiser accounts via SearchSuggestions (exact normalized name match)
 *  4. fallback: domain search (the domain given, or the brand's guessed .com if Google knows it)
 * Advertiser-first is deliberate: a plain domain search also returns resellers, agencies and
 * affiliates that merely link to the domain, which is noise when watching a competitor.
 */
export async function resolveGoogleTarget(target: string, fetchImpl: FetchLike): Promise<ResolvedGoogleTarget> {
    const t = parseTarget(target);
    if (t.advertiserIds.length) return { criteria: { kind: 'advertisers', advertiserIds: t.advertiserIds }, note: `advertiser IDs ${t.advertiserIds.join(', ')}` };
    if (t.domainOnly && t.domains.length) return { criteria: { kind: 'domain', domain: t.domains[0]! }, note: `domain ${t.domains[0]} (raw domain search)` };
    const name = t.names[0] ?? (t.domains[0] ? deriveCompanyName(t.domains[0]) : undefined);
    if (!name) throw new Error(`Empty target "${target}"`);

    const { advertisers, domains } = parseSuggestions(await googleRpc(fetchImpl, 'SearchService/SearchSuggestions', buildSuggestionsRequest(name)));
    const picked = pickAdvertisers(advertisers, name);
    if (picked.length) {
        return {
            criteria: { kind: 'advertisers', advertiserIds: picked.map((p) => p.advertiserId) },
            note: `${t.names[0] ? 'name' : 'domain'} "${t.names[0] ?? t.domains[0]}" → ${picked.map((p) => `${p.name} (${p.advertiserId}${p.country ? `, ${p.country}` : ''}, ~${p.adCount ?? '?'} ads)`).join('; ')}`,
        };
    }
    if (t.domains[0]) return { criteria: { kind: 'domain', domain: t.domains[0] }, note: `domain ${t.domains[0]} (no advertiser named "${name}" found; domain search may include resellers)` };
    const guess = `${compactName(name)}.com`;
    if (domains.includes(guess)) return { criteria: { kind: 'domain', domain: guess }, note: `name "${name}" → domain ${guess} (no exact advertiser match)` };
    const close = advertisers.slice(0, 5).map((a) => `${a.name} (${a.advertiserId})`);
    throw new Error(
        `Could not resolve Google advertiser "${name}". ${close.length ? `Closest suggestions: ${close.join(', ')}. ` : ''}Use a domain ("domain:example.com") or an AR… advertiser ID.`,
    );
}

function buildAd(target: string, s: GoogleCreativeSummary, opts: FetchAdsOptions, detail?: GoogleCreativeDetail, preview?: GooglePreviewContent): Ad {
    const format = googleFormat(detail?.formatCode ?? s.formatCode);
    const media = new Set<string>(s.imageUrls);
    if (!media.size && format === 'image') for (const u of preview?.imageUrls ?? []) media.add(u);
    if (preview?.youtubeVideoId) media.add(`https://youtu.be/${preview.youtubeVideoId}`);
    const inferred = !preview?.landingUrl ? landingFromDisplayUrl(preview?.displayUrl) : undefined;
    const singleRegion = opts.regions.length === 1 ? opts.regions[0] : undefined;
    const regions = detail?.regions.length ? detail.regions : opts.regions.filter((r) => r !== 'anywhere');
    return {
        id: makeAdId('google', s.creativeId),
        source: 'google',
        sourceAdId: s.creativeId,
        target,
        advertiserName: s.advertiserName ?? detail?.advertiserName ?? s.advertiserId,
        advertiserId: s.advertiserId,
        format,
        headline: preview?.headline,
        body: preview?.body,
        displayUrl: preview?.displayUrl,
        landingPageUrl: preview?.landingUrl ?? inferred,
        landingPageUrlInferred: inferred ? true : undefined,
        mediaUrls: [...media],
        regions,
        firstShownAt: s.firstShownAt,
        lastShownAt: s.lastShownAt ?? detail?.lastShownAt,
        adLibraryUrl: googleAdLibraryUrl(s.advertiserId, s.creativeId, singleRegion),
        previewUrl: s.previewUrl ?? detail?.variations.find((v) => v.previewUrl)?.previewUrl,
        scrapedAt: opts.now.toISOString(),
    };
}

async function fetchPreview(fetchImpl: FetchLike, url: string): Promise<GooglePreviewContent> {
    const res = await fetchImpl(url, { headers: { accept: '*/*', referer: `${GOOGLE_BASE}/` } });
    if (!res.ok) throw new HttpError(`preview HTTP ${res.status}`, res.status, url);
    return parsePreviewContent(await res.text(), url);
}

/** Live fetch: resolve → paginate SearchCreatives → enrich each creative (detail + preview). */
export async function fetchGoogleAds(target: string, opts: FetchAdsOptions): Promise<FetchAdsResult> {
    const fetchImpl = opts.fetch ?? (globalThis.fetch as FetchLike);
    const log: SourceLogger = opts.log ?? { info: () => undefined, warning: () => undefined };
    const { criteria, note } = await resolveGoogleTarget(target, fetchImpl);
    const regionCriteria = opts.regions
        .filter((r) => r !== 'anywhere')
        .map((r) => {
            const c = regionToGoogleCriterion(r);
            if (c === undefined) throw new Error(`Unknown region "${r}" (use ISO country codes like US, GB, DE)`);
            return c;
        });

    const summaries: GoogleCreativeSummary[] = [];
    const seen = new Set<string>();
    let token: string | undefined;
    let pages = 0;
    do {
        const pageSize = Math.min(GOOGLE_PAGE_SIZE, Math.max(1, opts.maxAds - summaries.length));
        const page = parseSearchCreatives(await googleRpc(fetchImpl, 'SearchService/SearchCreatives', buildSearchCreativesRequest(criteria, regionCriteria, pageSize, token)));
        pages++;
        for (const c of page.creatives) {
            if (seen.has(c.creativeId) || summaries.length >= opts.maxAds) continue;
            seen.add(c.creativeId);
            summaries.push(c);
        }
        token = page.nextPageToken;
        if (!page.creatives.length) token = undefined;
    } while (token && summaries.length < opts.maxAds);
    const complete = !token;

    let incomplete = 0;
    const ads = await mapLimit(summaries, opts.detailConcurrency ?? 3, async (s) => {
        if (opts.fetchDetails === false) return buildAd(target, s, opts);
        let detail: GoogleCreativeDetail | undefined;
        let preview: GooglePreviewContent | undefined;
        try {
            detail = parseCreativeDetail(await googleRpc(fetchImpl, 'LookupService/GetCreativeById', buildCreativeDetailRequest(s.advertiserId, s.creativeId)));
            // Search often returns a screenshot (`archive/simgad`) even when a later
            // GetCreativeById variation still has a content.js preview with the ad copy.
            const previewUrl = s.previewUrl ?? detail.variations.find((v) => v.previewUrl)?.previewUrl;
            if (previewUrl) preview = await fetchPreview(fetchImpl, previewUrl);
        } catch (err) {
            incomplete++;
            log.debug?.(`[google] details for ${s.creativeId} failed: ${err instanceof Error ? err.message : String(err)}`);
            const ad = buildAd(target, s, opts, detail, preview);
            ad.detailsIncomplete = true;
            return ad;
        }
        return buildAd(target, s, opts, detail, preview);
    });
    if (incomplete) log.warning(`[google] ${target}: details missing for ${incomplete}/${ads.length} ad(s); they keep their previous fingerprint.`);

    return {
        ads,
        complete,
        notes: [`resolved ${note}`, `${pages} page(s), ${ads.length} ad(s)${complete ? '' : ` (capped at maxAdsPerTarget=${opts.maxAds})`}`],
    };
}

/**
 * Google Ads Transparency Center adapter. Talks to the same internal RPC API the web UI
 * uses (see google-parse.ts for the wire format) through the shared HTTP client, which
 * impersonates Chrome's TLS fingerprint, throttles, retries and optionally proxies.
 */
export const googleTransparencyAdapter: SourceAdapter = {
    name: 'google',

    buildSearchUrl(target: string, region: string): string {
        const t = parseTarget(target);
        const params = new URLSearchParams();
        params.set('region', region && region !== 'anywhere' ? region.toUpperCase() : 'anywhere');
        if (t.advertiserIds.length) return `${GOOGLE_BASE}/advertiser/${t.advertiserIds[0]}?${params.toString()}`;
        if (t.domains.length) {
            params.set('domain', t.domains[0]!);
            return `${GOOGLE_BASE}/?${params.toString()}`;
        }
        return `${GOOGLE_BASE}/?${params.toString()}`;
    },

    unsupportedReason(target: string): string | undefined {
        return parseTarget(target).keyword ? 'keyword targets are LinkedIn-only (the Transparency Center has no keyword search)' : undefined;
    },

    async fetchAds(target: string, opts: FetchAdsOptions): Promise<FetchAdsResult> {
        if (opts.mockMode) return { ads: mockAds('google', target, opts.now, opts.regions).slice(0, opts.maxAds), complete: true };
        return fetchGoogleAds(target, opts);
    },
};
