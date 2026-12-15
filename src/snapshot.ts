import * as cheerio from 'cheerio';
import { normalizeText, sha256 } from './hash.js';
import type { LandingPageSnapshot } from './types.js';

export const MAX_SNAPSHOT_TEXT = 5000;
export const MAX_HEADINGS = 30;

export interface ExtractedPage {
    title: string;
    metaDescription: string;
    headings: string[];
    text: string;
}

/** Pure HTML → text extraction (no network). */
export function extractLandingPageText(html: string): ExtractedPage {
    const $ = cheerio.load(html);
    $('script, style, noscript, template, svg, iframe').remove();
    const title = normalizeText($('title').first().text());
    const metaDescription = normalizeText(
        $('meta[name="description"]').attr('content') ?? $('meta[property="og:description"]').attr('content') ?? '',
    );
    const headings = $('h1, h2, h3')
        .map((_, el) => normalizeText($(el).text()))
        .get()
        .filter(Boolean)
        .slice(0, MAX_HEADINGS);
    // Join individual text nodes with spaces so adjacent blocks ("<h2>A</h2><p>B</p>") don't fuse into "AB".
    const parts: string[] = [];
    $('body')
        .find('*')
        .addBack()
        .contents()
        .each((_, node) => {
            if (node.type === 'text') parts.push(node.data);
        });
    const text = normalizeText(parts.join(' ')).slice(0, MAX_SNAPSHOT_TEXT);
    return { title, metaDescription, headings, text };
}

/** Stable content hash — insensitive to whitespace/markup-only changes. */
export function hashSnapshot(page: ExtractedPage): string {
    return sha256([page.title, page.metaDescription, page.headings.join('\n'), page.text].join('␞'));
}

export function buildSnapshot(url: string, html: string, now: Date, extra: Partial<LandingPageSnapshot> = {}): LandingPageSnapshot {
    const page = extractLandingPageText(html);
    return { url, fetchedAt: now.toISOString(), ...page, hash: hashSnapshot(page), ...extra };
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Fetch a landing page with plain HTTP and snapshot it. Never throws — errors are
 * recorded on the snapshot so one bad URL doesn't fail the run.
 * TODO: fall back to Playwright for JS-rendered landing pages (empty body text).
 * TODO: route through Apify Proxy; respect robots/ratelimits per domain.
 */
export async function fetchLandingPageSnapshot(
    url: string,
    opts: { fetchImpl?: FetchLike; timeoutMs?: number; now?: Date } = {},
): Promise<LandingPageSnapshot> {
    const fetchImpl = opts.fetchImpl ?? (globalThis.fetch as FetchLike);
    const now = opts.now ?? new Date();
    try {
        const res = await fetchImpl(url, {
            redirect: 'follow',
            signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
            headers: { 'user-agent': 'Mozilla/5.0 (compatible; CompetitorAdsMonitor/0.1)', accept: 'text/html' },
        });
        const html = await res.text();
        return buildSnapshot(url, html, now, { status: res.status, finalUrl: res.url || url });
    } catch (err) {
        return {
            url,
            fetchedAt: now.toISOString(),
            title: '',
            metaDescription: '',
            headings: [],
            text: '',
            hash: '',
            error: err instanceof Error ? err.message : String(err),
        };
    }
}
