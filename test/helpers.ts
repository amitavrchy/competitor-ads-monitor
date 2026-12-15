import type { Ad } from '../src/types.js';

export function makeAd(overrides: Partial<Ad> = {}): Ad {
    return {
        id: 'google:abc',
        source: 'google',
        sourceAdId: 'abc',
        target: 'acme.com',
        advertiserName: 'Acme Inc',
        format: 'text',
        headline: 'Acme — best widgets',
        body: 'Buy now',
        callToAction: 'Shop',
        landingPageUrl: 'https://acme.com/lp',
        mediaUrls: [],
        regions: ['us'],
        adLibraryUrl: 'https://adstransparency.google.com/advertiser/AR1/creative/abc',
        scrapedAt: '2026-12-15T00:00:00.000Z',
        ...overrides,
    };
}
