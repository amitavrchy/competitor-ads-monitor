/**
 * Pure parsers for the public LinkedIn Ad Library (server-rendered HTML, no login).
 * Real saved pages live in test/fixtures/linkedin/.
 *
 *   Search:     /ad-library/search?accountOwner=<name>|keyword=<kw>[&countries=US,GB]
 *   Next pages: /ad-library/searchPaginationFragment?<same params>&paginationToken=<token>
 *               (token comes from <code id="paginationMetadata"><!--{"isLastPage":…,"paginationToken":…}--></code>)
 *   Detail:     /ad-library/detail/<adId>
 */
import * as cheerio from 'cheerio';
import type { Cheerio, CheerioAPI } from 'cheerio';
import { normalizeText } from '../hash.js';
import type { AdFormat } from '../types.js';
import { countryNameToRegion } from './geo.js';

export const LINKEDIN_BASE = 'https://www.linkedin.com';
export const LINKEDIN_AD_LIBRARY = `${LINKEDIN_BASE}/ad-library`;

export interface LinkedInCard {
    adId: string;
    creativeType?: string;
    advertiserName?: string;
    /** Commentary as shown on the card (may be truncated with "…"). */
    body?: string;
    headline?: string;
    mediaUrls: string[];
}

export interface PaginationMeta {
    isLastPage: boolean;
    paginationToken?: string;
}

/** data-creative-type → normalized format. */
export function linkedinFormat(creativeType: string | undefined, label?: string): AdFormat {
    const t = `${creativeType ?? ''} ${label ?? ''}`.toUpperCase();
    if (/CAROUSEL/.test(t)) return 'carousel';
    if (/VIDEO/.test(t)) return 'video';
    if (/DOCUMENT/.test(t)) return 'document';
    if (/TEXT_AD|\bTEXT AD\b|SPOTLIGHT|MESSAGE|CONVERSATION|EVENT|JOB|FOLLOWER/.test(t)) return 'text';
    if (/IMAGE|STATUS_UPDATE|SPONSORED_UPDATE|ARTICLE/.test(t)) return 'image';
    return 'unknown';
}

const text = ($el: Cheerio<any>) => normalizeText($el.first().text()) || undefined;

function mediaFrom($: CheerioAPI, root: Cheerio<any>): string[] {
    const urls = new Set<string>();
    root.find('img[data-delayed-url], img[src], video[data-poster-url]').each((_, el) => {
        const $el = $(el);
        if ($el.attr('alt') === 'advertiser logo' || /hue-web-entity__image|company-logo/.test(`${$el.attr('class') ?? ''} ${$el.attr('data-delayed-url') ?? ''}`)) return;
        const u = $el.attr('data-delayed-url') ?? $el.attr('data-poster-url') ?? $el.attr('src');
        if (u && /^https:\/\/media\.licdn\.com\//.test(u)) urls.add(u);
    });
    return [...urls];
}

export function parsePaginationMeta(html: string): PaginationMeta {
    const m = /<code[^>]*id="paginationMetadata"[^>]*>\s*<!--([\s\S]*?)-->\s*<\/code>/.exec(html);
    if (!m) return { isLastPage: true };
    try {
        const meta = JSON.parse(m[1]!) as { isLastPage?: boolean; paginationToken?: string };
        return { isLastPage: meta.isLastPage !== false || !meta.paginationToken, paginationToken: meta.paginationToken };
    } catch {
        return { isLastPage: true };
    }
}

/** Parse a search page or a pagination fragment into ad cards + pagination metadata. */
export function parseSearchResults(html: string): { cards: LinkedInCard[]; pagination: PaginationMeta } {
    const $ = cheerio.load(html);
    const cards: LinkedInCard[] = [];
    const seen = new Set<string>();
    $('li.search-result-item, .search-result-item').each((_, el) => {
        const card = $(el);
        const href = card.find('a[href*="/ad-library/detail/"]').first().attr('href') ?? '';
        const adId = /\/ad-library\/detail\/(\d+)/.exec(href)?.[1];
        if (!adId || seen.has(adId)) return;
        seen.add(adId);
        const label = card.find('[aria-label]').first().attr('aria-label') ?? '';
        cards.push({
            adId,
            creativeType: card.find('[data-creative-type]').first().attr('data-creative-type'),
            // Card aria-label: "HubSpot, Video Ad, View details"
            advertiserName: text(card.find('.base-ad-preview-card .font-bold').first()) ?? (label.split(',')[0]?.trim() || undefined),
            body: text(card.find('.commentary__content')),
            headline: text(card.find('.sponsored-content-headline h2, .sponsored-content-headline h3')),
            mediaUrls: mediaFrom($, card),
        });
    });
    return { cards, pagination: parsePaginationMeta(html) };
}

export interface LinkedInDetail {
    adId?: string;
    creativeType?: string;
    /** "Video Ad", "Single Image Ad", "Carousel Ad", … */
    formatLabel?: string;
    advertiserName?: string;
    /** Numeric company id from /company/<id> when the advertiser is a company page. */
    advertiserId?: string;
    advertiserUrl?: string;
    paidBy?: string;
    body?: string;
    headline?: string;
    description?: string;
    callToAction?: string;
    landingPageUrl?: string;
    mediaUrls: string[];
    firstShownAt?: string;
    lastShownAt?: string;
    impressions?: string;
    impressionsByCountry: Array<{ country: string; region?: string; percent: number }>;
    targeting: Record<string, string>;
}

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

/** "Dec 11, 2026" → "2026-12-11". */
export function parseLinkedInDate(value: string | undefined): string | undefined {
    const m = /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(value ?? '');
    const month = m && MONTHS[m[1]!.toLowerCase()];
    return m && month ? `${m[3]}-${month}-${m[2]!.padStart(2, '0')}` : undefined;
}

/** "Ran from Dec 11, 2026 to Dec 15, 2026" / "Ran from Dec 11, 2026" → [first, last]. */
export function parseRunDates(value: string | undefined): [string | undefined, string | undefined] {
    if (!value) return [undefined, undefined];
    const [from, to] = value.split(/\bto\b/i);
    return [parseLinkedInDate(from), parseLinkedInDate(to)];
}

function isLinkedInHost(url: string): boolean {
    try {
        const host = new URL(url, LINKEDIN_BASE).host;
        return /(^|\.)linkedin\.com$|(^|\.)licdn\.com$/.test(host);
    } catch {
        return true;
    }
}

/** LinkedIn sometimes wraps the click-through as /redir/redirect?url=… or lnkd.in. */
function unwrapLinkedInHref(href: string): string | undefined {
    const raw = href.trim().replace(/&amp;/g, '&');
    if (!raw) return undefined;
    if (/^https?:\/\//i.test(raw) && !isLinkedInHost(raw)) return raw;
    try {
        const u = new URL(raw, LINKEDIN_BASE);
        if (/(^|\.)linkedin\.com$/.test(u.host)) {
            const dest = u.searchParams.get('url') ?? u.searchParams.get('dest') ?? u.searchParams.get('u');
            if (dest && /^https?:\/\//i.test(dest)) return dest;
        }
        return undefined;
    } catch {
        return undefined;
    }
}

const CREATIVE_LINK = /content_image|headline_content|ad_detail_cta|ad_preview_cta|destination/i;

/**
 * Destination URL. LinkedIn only exposes the click-through on some ads: a linked
 * creative image/headline/CTA, or an external URL in the commentary. Many ads
 * render the CTA as a non-navigating button and omit the landing page entirely.
 */
function findLandingUrl($: CheerioAPI, preview: Cheerio<any>): string | undefined {
    const links = preview
        .find('a[href]')
        .toArray()
        .map((a) => ({ href: unwrapLinkedInHref($(a).attr('href') ?? ''), ctl: $(a).attr('data-tracking-control-name') ?? '' }))
        .filter((a): a is { href: string; ctl: string } => !!a.href && !isLinkedInHost(a.href));
    const creative = links.find((a) => CREATIVE_LINK.test(a.ctl));
    const nonCommentary = links.find((a) => !/commentary/.test(a.ctl));
    return (creative ?? nonCommentary ?? links[0])?.href;
}

export function parseDetailPage(html: string): LinkedInDetail {
    const $ = cheerio.load(html);
    const preview = $('.ad-preview-container .ad-preview-variant').first().length
        ? $('.ad-preview-container .ad-preview-variant').first()
        : $('.ad-preview').first();
    const rail = $('.ad-detail-right-rail').first();

    const advertiserLink = rail.find('a[data-tracking-control-name="ad_library_about_ad_advertiser"]').first();
    const advertiserHref = advertiserLink.attr('href') ?? preview.find('a[data-tracking-control-name="ad_library_ad_preview_advertiser"]').attr('href');
    const advertiserUrl = advertiserHref?.split('?')[0];
    const [firstShownAt, lastShownAt] = parseRunDates(text(rail.find('.about-ad__availability-duration')));

    const impressionsByCountry: LinkedInDetail['impressionsByCountry'] = [];
    rail.find('.ad-analytics__country-impressions').each((_, el) => {
        const label = $(el).attr('aria-label') ?? '';
        const m = /^(.*?),\s*impressions\s*(\d+(?:\.\d+)?)%/i.exec(label);
        const country = m?.[1]?.trim() ?? text($(el).find('p').first());
        const percent = Number(m?.[2] ?? $(el).find('progress').attr('value'));
        if (country && Number.isFinite(percent)) impressionsByCountry.push({ country, region: countryNameToRegion(country), percent });
    });

    let impressions: string | undefined;
    rail.find('p').each((_, el) => {
        if (normalizeText($(el).text()) === 'Total Impressions') impressions = text($(el).next('p'));
    });

    const targeting: Record<string, string> = {};
    rail.find('h3').each((_, el) => {
        const key = normalizeText($(el).text());
        const seg = $(el).nextAll('p').first();
        if (!key || !seg.length) return;
        const clone = seg.clone();
        const others = normalizeText(clone.find('.ad-targeting__other-segments').text());
        clone.find('.ad-targeting__other-segments, button').remove();
        let value = normalizeText(clone.text()).replace(/\s+and$/, '');
        if (others) value = `${value}, ${others}`;
        if (value) targeting[key] = value;
    });
    rail.find('table tbody tr').each((_, tr) => {
        const cells = $(tr).find('td');
        const name = normalizeText(cells.eq(0).text());
        const icon = (i: number) => cells.eq(i).find('li-icon').attr('type');
        if (name) targeting[`${name} (targeted/excluded)`] = `${icon(1) === 'check' ? 'yes' : 'no'}/${icon(2) === 'check' ? 'yes' : 'no'}`;
    });

    const formatLabel = text(rail.find('p').first());
    return {
        adId: /\/ad-library\/detail\/(\d+)/.exec($('link[rel="canonical"]').attr('href') ?? '')?.[1],
        creativeType: $('[data-creative-type]').first().attr('data-creative-type'),
        formatLabel: formatLabel && /\bAd\b/.test(formatLabel) ? formatLabel : undefined,
        advertiserName: text(advertiserLink) ?? text(preview.find('a[data-tracking-control-name="ad_library_ad_preview_advertiser"]')),
        advertiserId: /\/company\/(\d+)/.exec(advertiserUrl ?? '')?.[1],
        advertiserUrl,
        paidBy: text(rail.find('.about-ad__paying-entity'))?.replace(/^Paid for by\s*/i, ''),
        body: text(preview.find('.commentary__content')),
        headline: text(preview.find('.sponsored-content-headline h2, .sponsored-content-headline h3, [class*="headline"] h2')),
        description: text(preview.find('.sponsored-content-headline__description')),
        callToAction: text(preview.find('[data-tracking-control-name="ad_library_ad_detail_cta"]')),
        landingPageUrl: findLandingUrl($, preview),
        mediaUrls: mediaFrom($, preview),
        firstShownAt,
        lastShownAt,
        impressions,
        impressionsByCountry,
        targeting,
    };
}

export function buildLinkedInSearchUrl(params: { accountOwner?: string; keyword?: string; regions: string[] }, paginationToken?: string): string {
    const q = new URLSearchParams();
    if (params.accountOwner) q.set('accountOwner', params.accountOwner);
    if (params.keyword) q.set('keyword', params.keyword);
    // The UI's filter is a native form with one checkbox per country → repeated `countries=` params.
    for (const c of params.regions.filter((r) => r !== 'anywhere')) q.append('countries', c.toUpperCase());
    if (paginationToken) q.set('paginationToken', paginationToken);
    return `${LINKEDIN_AD_LIBRARY}/${paginationToken ? 'searchPaginationFragment' : 'search'}?${q.toString()}`;
}

export function linkedinDetailUrl(adId: string): string {
    return `${LINKEDIN_AD_LIBRARY}/detail/${adId}`;
}
