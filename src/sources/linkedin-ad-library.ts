import { mockAds } from '../fixtures/mock-ads.js';
import { BROWSER_USER_AGENT, HttpError, mapLimit, type FetchLike } from '../http.js';
import { advertiserMatchesQuery, deriveCompanyName, parseTarget } from '../targets.js';
import type { Ad } from '../types.js';
import {
    buildLinkedInSearchUrl,
    linkedinDetailUrl,
    linkedinFormat,
    parseDetailPage,
    parseSearchResults,
    type LinkedInCard,
    type LinkedInDetail,
} from './linkedin-parse.js';
import { makeAdId, type FetchAdsOptions, type FetchAdsResult, type SourceAdapter, type SourceLogger } from './types.js';

const HTML_HEADERS = {
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'accept-language': 'en-US,en;q=0.9',
    'user-agent': BROWSER_USER_AGENT,
};

/** Safety cap on search pagination (matters when name filtering discards most results). */
const MAX_SEARCH_PAGES = 25;

export interface LinkedInQuery {
    accountOwner?: string;
    keyword?: string;
    /** How the query was derived (for the run log). */
    note: string;
}

/**
 * LinkedIn searches by advertiser name ("account owner") or keyword, never by domain.
 * - `keyword:<text>`  → keyword search
 * - a name (or the name part of `Name|domain`) → accountOwner search
 * - a bare domain → accountOwner = {@link deriveCompanyName} (registrable label, e.g. hubspot.com → "hubspot")
 */
export function linkedinQueryFor(target: string): LinkedInQuery {
    const t = parseTarget(target);
    if (t.keyword) return { keyword: t.keyword, note: `keyword "${t.keyword}"` };
    if (t.names.length) return { accountOwner: t.names[0], note: `account owner "${t.names[0]}"` };
    if (t.domains.length) {
        const name = deriveCompanyName(t.domains[0]!);
        return { accountOwner: name, note: `account owner "${name}" (derived from ${t.domains[0]}; override with "Name|${t.domains[0]}")` };
    }
    // Only Google advertiser IDs given — nothing LinkedIn can search for.
    return { note: 'no name/domain/keyword' };
}

async function getHtml(fetchImpl: FetchLike, url: string): Promise<string> {
    const res = await fetchImpl(url, { headers: HTML_HEADERS });
    const html = await res.text();
    if (/\/(authwall|checkpoint|uas\/login)/.test(res.url)) {
        throw new HttpError(`LinkedIn redirected to its login wall (${res.url.split('?')[0]}) — likely rate-limited; use Apify Proxy (RESIDENTIAL).`, res.status, url);
    }
    if (!res.ok) throw new HttpError(`LinkedIn HTTP ${res.status} for ${url}`, res.status, url);
    return html;
}

function buildAd(target: string, card: LinkedInCard, opts: FetchAdsOptions, detail?: LinkedInDetail): Ad {
    const regionsFromImpressions = [...new Set((detail?.impressionsByCountry ?? []).map((c) => c.region).filter((r): r is string => !!r))];
    const body = detail?.body ?? card.body;
    return {
        id: makeAdId('linkedin', card.adId),
        source: 'linkedin',
        sourceAdId: card.adId,
        target,
        advertiserName: detail?.advertiserName ?? card.advertiserName ?? 'unknown',
        advertiserId: detail?.advertiserId,
        format: linkedinFormat(detail?.creativeType ?? card.creativeType, detail?.formatLabel),
        headline: detail?.headline ?? card.headline,
        body: body ?? detail?.description,
        callToAction: detail?.callToAction,
        landingPageUrl: detail?.landingPageUrl,
        mediaUrls: detail?.mediaUrls.length ? detail.mediaUrls : card.mediaUrls,
        regions: regionsFromImpressions.length ? regionsFromImpressions.sort() : opts.regions.filter((r) => r !== 'anywhere'),
        firstShownAt: detail?.firstShownAt,
        lastShownAt: detail?.lastShownAt,
        adLibraryUrl: linkedinDetailUrl(card.adId),
        paidBy: detail?.paidBy,
        impressions: detail?.impressions,
        impressionsByCountry: detail?.impressionsByCountry.length ? detail.impressionsByCountry : undefined,
        targeting: detail && Object.keys(detail.targeting).length ? detail.targeting : undefined,
        scrapedAt: opts.now.toISOString(),
    };
}

/** Live fetch: search (+ pagination fragments) → detail page per ad. */
export async function fetchLinkedInAds(target: string, opts: FetchAdsOptions): Promise<FetchAdsResult> {
    const fetchImpl = opts.fetch ?? (globalThis.fetch as FetchLike);
    const log: SourceLogger = opts.log ?? { info: () => undefined, warning: () => undefined };
    const query = linkedinQueryFor(target);
    if (!query.accountOwner && !query.keyword) throw new Error(`Nothing to search on LinkedIn for "${target}" (give a company name or domain)`);

    const cards: LinkedInCard[] = [];
    const seen = new Set<string>();
    let token: string | undefined;
    let pages = 0;
    let isLastPage = false;
    let filteredOut = 0;
    let looseMatch = false;
    do {
        const url = buildLinkedInSearchUrl({ ...query, regions: opts.regions }, token);
        const html = await getHtml(fetchImpl, url);
        const { cards: found, pagination } = parseSearchResults(html);
        pages++;
        if (!found.length && pages === 1 && !/No results found/i.test(html)) {
            // Neither cards nor the empty-state message: markup changed or we got a bot page. Fail loudly.
            throw new Error(`LinkedIn search page for "${target}" had no ad cards and no "No results" marker (layout change or block?)`);
        }
        // First page decides the strictness: exact brand-name matches if there are any, else word-boundary matches.
        if (pages === 1 && query.accountOwner) looseMatch = !found.some((c) => advertiserMatchesQuery(c.advertiserName, query.accountOwner!, 'exact'));
        for (const c of found) {
            if (seen.has(c.adId) || cards.length >= opts.maxAds) continue;
            // accountOwner search is fuzzy; keyword search is intentionally not filtered.
            if (query.accountOwner && !advertiserMatchesQuery(c.advertiserName, query.accountOwner, looseMatch ? 'loose' : 'exact')) {
                filteredOut++;
                continue;
            }
            seen.add(c.adId);
            cards.push(c);
        }
        isLastPage = pagination.isLastPage || !found.length;
        token = pagination.paginationToken;
    } while (!isLastPage && token && cards.length < opts.maxAds && pages < MAX_SEARCH_PAGES);
    const complete = isLastPage;

    let incomplete = 0;
    const ads = await mapLimit(cards, opts.detailConcurrency ?? 3, async (card) => {
        if (opts.fetchDetails === false) return buildAd(target, card, opts);
        try {
            return buildAd(target, card, opts, parseDetailPage(await getHtml(fetchImpl, linkedinDetailUrl(card.adId))));
        } catch (err) {
            incomplete++;
            log.debug?.(`[linkedin] detail ${card.adId} failed: ${err instanceof Error ? err.message : String(err)}`);
            const ad = buildAd(target, card, opts);
            ad.detailsIncomplete = true;
            return ad;
        }
    });
    if (incomplete) log.warning(`[linkedin] ${target}: detail pages failed for ${incomplete}/${ads.length} ad(s); they keep their previous fingerprint.`);

    return {
        ads,
        complete,
        notes: [`searched ${query.note}${filteredOut ? `, ignored ${filteredOut} fuzzy-match ad(s) from other advertisers` : ''}`, `${pages} page(s), ${ads.length} ad(s)${complete ? '' : ` (capped at maxAdsPerTarget=${opts.maxAds})`}`],
    };
}

/**
 * LinkedIn Ad Library adapter. The library is public and server-rendered, so plain HTTP
 * (via the shared throttled/retrying/proxied client) is enough — no browser needed.
 */
export const linkedinAdLibraryAdapter: SourceAdapter = {
    name: 'linkedin',

    buildSearchUrl(target: string, region: string): string {
        const q = linkedinQueryFor(target);
        return buildLinkedInSearchUrl({ accountOwner: q.accountOwner, keyword: q.keyword, regions: [region] });
    },

    unsupportedReason(target: string): string | undefined {
        const q = linkedinQueryFor(target);
        return q.accountOwner || q.keyword ? undefined : 'Google advertiser IDs only — add a company name, e.g. "HubSpot|AR…"';
    },

    async fetchAds(target: string, opts: FetchAdsOptions): Promise<FetchAdsResult> {
        if (opts.mockMode) return { ads: mockAds('linkedin', target, opts.now, opts.regions).slice(0, opts.maxAds), complete: true };
        return fetchLinkedInAds(target, opts);
    },
};
