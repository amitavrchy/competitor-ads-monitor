import type { Ad, SourceName } from '../types.js';
import { makeAdId, toBareDomain } from '../sources/types.js';

/**
 * Deterministic fixture ads so the full pipeline (diff → snapshot → notify →
 * dataset) runs without live scraping. Each target gets 3 "evergreen" ads plus
 * one ad keyed on the current UTC date, so consecutive daily runs produce a
 * "new" ad and a "removed" ad — handy for demoing the monitor.
 */
export function mockAds(source: SourceName, target: string, now: Date, regions: string[]): Ad[] {
    const slug = toBareDomain(target).replace(/[^a-z0-9]+/g, '-');
    const day = now.toISOString().slice(0, 10);
    const scrapedAt = now.toISOString();
    const base = (n: string, headline: string, body: string, format: Ad['format']): Ad => ({
        id: makeAdId(source, `${slug}-${n}`),
        source,
        sourceAdId: `${slug}-${n}`,
        target,
        advertiserName: target,
        format,
        headline,
        body,
        callToAction: 'Learn more',
        landingPageUrl: `https://example.com/${slug}/${n}`,
        mediaUrls: [],
        regions,
        firstShownAt: '2026-01-01',
        lastShownAt: day,
        adLibraryUrl: `https://example.com/ad-library/${source}/${slug}-${n}`,
        scrapedAt,
    });
    return [
        base('evergreen-1', `${target} — the #1 platform`, 'Start your free trial today.', 'text'),
        base('evergreen-2', `Why teams switch to ${target}`, 'See the comparison.', 'image'),
        base('evergreen-3', `${target} customer stories`, 'Watch how leaders grow.', 'video'),
        base(`daily-${day}`, `${target} offer for ${day}`, 'Limited-time pricing.', 'image'),
    ];
}

/** Fake landing page HTML for mock mode (no network). */
export function mockLandingPageHtml(url: string): string {
    return `<!doctype html><html><head><title>Landing ${url}</title>
<meta name="description" content="Mock landing page for ${url}"></head>
<body><nav>Home | Pricing</nav><h1>Grow faster</h1><h2>Pricing that scales</h2>
<p>This is mock landing page content for ${url}.</p><script>var x = 1;</script></body></html>`;
}
