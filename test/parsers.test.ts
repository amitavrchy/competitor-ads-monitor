import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as g from '../src/sources/google-parse.js';
import * as l from '../src/sources/linkedin-parse.js';
import { regionToGoogleCriterion, googleCriterionToRegion } from '../src/sources/geo.js';
import { deriveCompanyName, isGoogleAdvertiserId, parseTarget } from '../src/targets.js';

const fx = (p: string) => readFileSync(new URL(`./fixtures/${p}`, import.meta.url), 'utf8');

describe('Google parsers (real saved responses)', () => {
    it('parses SearchCreatives with pagination token and first/last shown', () => {
        const page = g.parseSearchCreatives(JSON.parse(fx('google/search-creatives-hubspot-domain.json')));
        expect(page.creatives.length).toBeGreaterThan(0);
        const c = page.creatives[0]!;
        expect(c.advertiserId).toMatch(/^AR\d+$/);
        expect(c.creativeId).toMatch(/^CR\d+$/);
        expect(c.advertiserName).toBe('Hubspot, Inc.');
        expect(Date.parse(c.firstShownAt!)).toBeLessThanOrEqual(Date.parse(c.lastShownAt!));
        expect(c.imageUrls[0]).toMatch(/^https:\/\//);
        expect(page.nextPageToken).toBeTruthy();
    });
    it('parses creative detail variations', () => {
        const d = g.parseCreativeDetail(JSON.parse(fx('google/creative-by-id-image.json')));
        expect(d.advertiserName).toBe('Nike, Inc.');
        expect(d.variations.length).toBeGreaterThan(1);
    });
    it('extracts headline/display URL from a text-ad preview script', () => {
        const p = g.parsePreviewContent(fx('google/preview-text-ad.js.txt'));
        expect(p.headline).toContain('NIKE');
        expect(p.body).toBeTruthy();
        expect(p.displayUrl).toContain('nike.com');
        expect(g.landingFromDisplayUrl(p.displayUrl)).toMatch(/^https:\/\/www\.nike\.com\/?$/);
    });
    it('extracts copy from the current data-p text-ad layouts', () => {
        const aix = g.parsePreviewContent(fx('google/preview-text-ad-aix.js.txt'));
        expect(aix.headline).toBe('HubSpot Free CRM - No Contract Needed');
        expect(aix.body).toContain('AI-powered tools');
        expect(aix.displayUrl).toContain('hubspot.com');
        expect(aix.headline).not.toMatch(/about this ad/i);

        const local = g.parsePreviewContent(fx('google/preview-text-ad-local.js.txt'));
        expect(local.headline).toBe('Nike® Official Site');
        expect(local.body).toContain('25% off');
        expect(local.displayUrl).toBe('nike.com');

        const dynamic = g.parsePreviewContent(fx('google/preview-text-ad-dynamic.js.txt'));
        expect(dynamic.headline).toBeUndefined();
        expect(dynamic.body).toContain('Nike Men');
        expect(dynamic.displayUrl).toBeUndefined();
    });
    it('extracts landing URL and YouTube id from a video preview script', () => {
        const p = g.parsePreviewContent(fx('google/preview-video-ad.js.txt'));
        expect(p.landingUrl).toContain('hubspot.com');
        expect(p.youtubeVideoId).toBe('yiG2lE3wqrY');
        expect(p.headline).toBe('Follow up faster. Close more deals.');
        expect(p.body).toContain('HubSpot keeps track');
        expect(p.displayUrl).toBe('hubspot.com');
    });
    it('extracts video headline/body from a live preview script', () => {
        const p = g.parsePreviewContent(fx('google/preview-video-ad-live.js.txt'));
        expect(p.headline).toBeTruthy();
        expect(p.body).toBeTruthy();
        expect(p.landingUrl).toContain('hubspot.com');
        expect(p.youtubeVideoId).toBe('yiG2lE3wqrY');
    });
    it('tolerates empty responses', () => {
        expect(g.parseSuggestions({})).toEqual({ advertisers: [], domains: [] });
        expect(g.parseSearchCreatives({}).creatives).toEqual([]);
    });
    it('builds region-filtered requests', () => {
        const us = regionToGoogleCriterion('us');
        expect(us).toBe(2840);
        expect(googleCriterionToRegion(2840)).toBe('us');
        const body = JSON.stringify(g.buildSearchCreativesRequest({ kind: 'domain', domain: 'hubspot.com' }, [2840], 40));
        expect(body).toContain('hubspot.com');
        expect(body).toContain('2840');
    });
});

describe('LinkedIn parsers (real saved pages)', () => {
    it('parses search result cards and pagination', () => {
        const r = l.parseSearchResults(fx('linkedin/search-hubspot.html'));
        expect(r.cards.length).toBeGreaterThan(10);
        expect(r.cards[0]!.adId).toMatch(/^\d+$/);
        expect(r.cards[0]!.advertiserName).toBe('HubSpot');
        expect(r.pagination.isLastPage).toBe(false);
        expect(r.pagination.paginationToken).toBeTruthy();
    });
    it('parses a pagination fragment and the no-results page', () => {
        expect(l.parseSearchResults(fx('linkedin/search-fragment-hubspot.html')).cards.length).toBeGreaterThan(0);
        const empty = l.parseSearchResults(fx('linkedin/search-no-results.html'));
        expect(empty.cards).toEqual([]);
        expect(empty.pagination.isLastPage).toBe(true);
    });
    it('parses detail pages (image, video, EU impressions)', () => {
        const img = l.parseDetailPage(fx('linkedin/detail-image-hubspot.html'));
        expect(img).toMatchObject({ adId: '1663867204', advertiserName: 'HubSpot', advertiserId: '68529', callToAction: 'Download', paidBy: 'HubSpot, Inc.' });
        expect(img.landingPageUrl).toBeUndefined();
        expect(l.linkedinFormat(img.creativeType, img.formatLabel)).toBe('image');
        const vid = l.parseDetailPage(fx('linkedin/detail-video-hubspot.html'));
        expect(l.linkedinFormat(vid.creativeType, vid.formatLabel)).toBe('video');
        const eu = l.parseDetailPage(fx('linkedin/detail-eu-impressions.html'));
        expect(eu.advertiserName).toBe('AdPlug MCP');
        const linked = l.parseDetailPage(fx('linkedin/detail-image-with-landing.html'));
        expect(linked.landingPageUrl).toMatch(/^https:\/\/offers\.hubspot\.com\/agent-ready-business-playbook/);
        expect(linked.headline).toBe('Download for free');
        const noLanding = l.parseDetailPage(fx('linkedin/detail-image-no-landing.html'));
        expect(noLanding.headline).toBe('Download for free');
        expect(noLanding.landingPageUrl).toBeUndefined();
        const commentary = l.parseDetailPage(fx('linkedin/detail-video-commentary-links.html'));
        expect(commentary.landingPageUrl).toBe('http://boundarycontrol.com');
    });
    it('parses run dates and builds URLs', () => {
        expect(l.parseRunDates('Ran from Jan 5, 2024 to Feb 6, 2024')).toEqual(['2024-01-05', '2024-02-06']);
        expect(l.buildLinkedInSearchUrl({ accountOwner: 'hubspot', regions: ['us'] })).toBe('https://www.linkedin.com/ad-library/search?accountOwner=hubspot&countries=US');
        expect(l.linkedinDetailUrl('123')).toContain('/ad-library/detail/123');
    });
});

describe('target parsing', () => {
    it('splits names, domains, AR ids and keywords', () => {
        expect(parseTarget('HubSpot|hubspot.com')).toMatchObject({ names: ['HubSpot'], domains: ['hubspot.com'] });
        expect(parseTarget('AR10072600183532683265').advertiserIds).toEqual(['AR10072600183532683265']);
        expect(parseTarget('keyword:crm software').keyword).toBe('crm software');
        expect(isGoogleAdvertiserId('AR123')).toBe(false);
    });
    it('derives company names from domains', () => {
        expect(deriveCompanyName('www.hubspot.com')).toBe('hubspot');
        expect(deriveCompanyName('bbc.co.uk')).toBe('bbc');
        expect(deriveCompanyName('monday-com.io')).toBe('monday com');
    });
});

describe('LinkedIn advertiser filter', () => {
    it('matches exact brand names and rejects fuzzy namesakes', async () => {
        const { advertiserMatchesQuery } = await import('../src/targets.js');
        expect(advertiserMatchesQuery('Nike, Inc.', 'Nike', 'exact')).toBe(true);
        expect(advertiserMatchesQuery('Niken Patel', 'Nike', 'loose')).toBe(false);
        expect(advertiserMatchesQuery('Transform With Nike', 'Nike', 'exact')).toBe(false);
        expect(advertiserMatchesQuery('Meta Platforms', 'Meta', 'loose')).toBe(true);
    });
});
