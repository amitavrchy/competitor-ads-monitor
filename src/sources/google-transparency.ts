import { log } from 'apify';
import { PlaywrightCrawler } from 'crawlee';
import { mockAds } from '../fixtures/mock-ads.js';
import type { Ad } from '../types.js';
import { looksLikeDomain, toBareDomain, type FetchAdsOptions, type SourceAdapter } from './types.js';

const BASE = 'https://adstransparency.google.com';

/**
 * Google Ads Transparency Center adapter.
 *
 * The public UI is backed by an internal RPC API (`/anji/_/rpc/SearchService/...`)
 * that returns protobuf-ish JSON. Live extraction requires reverse-engineering
 * those calls; until then the live path is a stub.
 */
export const googleTransparencyAdapter: SourceAdapter = {
    name: 'google',

    buildSearchUrl(target: string, region: string): string {
        const params = new URLSearchParams();
        if (region && region !== 'anywhere') params.set('region', region.toUpperCase());
        if (looksLikeDomain(target)) {
            params.set('domain', toBareDomain(target));
            return `${BASE}/?${params.toString()}`;
        }
        // Advertiser IDs look like "AR01234567890123456789"
        if (/^AR\d{10,}$/.test(target)) return `${BASE}/advertiser/${target}?${params.toString()}`;
        // TODO(live): resolve advertiser name → AR id via SearchSuggestions RPC.
        return `${BASE}/?${params.toString()}`;
    },

    async fetchAds(target: string, opts: FetchAdsOptions): Promise<Ad[]> {
        if (opts.mockMode) return mockAds('google', target, opts.now, opts.regions).slice(0, opts.maxAds);
        return fetchLive(target, opts, this.buildSearchUrl.bind(this));
    },
};

async function fetchLive(target: string, opts: FetchAdsOptions, buildUrl: (t: string, r: string) => string): Promise<Ad[]> {
    const ads: Ad[] = [];
    const urls = opts.regions.map((r) => buildUrl(target, r));
    const crawler = new PlaywrightCrawler({
        maxRequestsPerCrawl: urls.length,
        headless: true,
        async requestHandler({ page, request }) {
            log.info(`[google] opening ${request.url}`);
            await page.waitForLoadState('networkidle').catch(() => undefined);
            // TODO(live): intercept `SearchService/SearchCreatives` RPC responses via
            //   page.on('response') instead of scraping the DOM; paginate with the
            //   returned cursor until opts.maxAds; map creative → Ad (id = creative id,
            //   format, first/last shown, region list, preview/landing URL).
            // TODO(live): proxy config (Apify residential) + retry/backoff on 429.
        },
    });
    await crawler.run(urls);
    log.warning(`[google] live scraping not implemented yet — returned ${ads.length} ads for "${target}". Use mockMode for now.`);
    return ads;
}
