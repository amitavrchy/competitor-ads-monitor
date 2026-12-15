import { log } from 'apify';
import { PlaywrightCrawler } from 'crawlee';
import { mockAds } from '../fixtures/mock-ads.js';
import type { Ad } from '../types.js';
import { looksLikeDomain, toBareDomain, type FetchAdsOptions, type SourceAdapter } from './types.js';

const BASE = 'https://www.linkedin.com/ad-library';

/**
 * LinkedIn Ad Library adapter. Public, no login required for search.
 * Search: /ad-library/search?accountOwner=<name>&countries=<CC>
 * Detail: /ad-library/detail/<adId>
 */
export const linkedinAdLibraryAdapter: SourceAdapter = {
    name: 'linkedin',

    buildSearchUrl(target: string, region: string): string {
        const params = new URLSearchParams();
        // LinkedIn searches by advertiser (account owner) name, not domain.
        // TODO(live): map domain → LinkedIn company name (e.g. via company page lookup).
        const owner = looksLikeDomain(target) ? toBareDomain(target).split('.')[0]! : target;
        params.set('accountOwner', owner);
        if (region && region !== 'anywhere') params.set('countries', region.toUpperCase());
        return `${BASE}/search?${params.toString()}`;
    },

    async fetchAds(target: string, opts: FetchAdsOptions): Promise<Ad[]> {
        if (opts.mockMode) return mockAds('linkedin', target, opts.now, opts.regions).slice(0, opts.maxAds);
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
            log.info(`[linkedin] opening ${request.url}`);
            await page.waitForLoadState('domcontentloaded');
            // TODO(live): results are server-rendered cards with links to /ad-library/detail/<id>.
            //   Collect detail links (+ "Load more" pagination) up to opts.maxAds, then open each
            //   detail page for: advertiser, format, headline/body, CTA, destination URL,
            //   impressions range, run dates, targeting regions. Map → Ad.
            // TODO(live): selectors are unstable; verify against live HTML before shipping.
        },
    });
    await crawler.run(urls);
    log.warning(`[linkedin] live scraping not implemented yet — returned ${ads.length} ads for "${target}". Use mockMode for now.`);
    return ads;
}
