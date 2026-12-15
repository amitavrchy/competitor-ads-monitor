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

/** Renders a URL in a real browser and returns the final DOM HTML (see render.ts). */
export type RenderPage = (url: string) => Promise<{ html: string; finalUrl?: string; status?: number }>;

/** Plain-HTML body text shorter than this is treated as "JS-rendered shell" and triggers the browser fallback. */
export const MIN_STATIC_TEXT = 200;

function failed(url: string, now: Date, error: unknown): LandingPageSnapshot {
    return {
        url,
        fetchedAt: now.toISOString(),
        title: '',
        metaDescription: '',
        headings: [],
        text: '',
        hash: '',
        error: error instanceof Error ? error.message : String(error),
    };
}

/**
 * Fetch a landing page with plain HTTP and snapshot it. When the static HTML has (almost) no
 * body text (SPA shell, bot wall) and `renderPage` is given, re-fetch it in Playwright and use
 * that DOM instead. Never throws — errors are recorded on the snapshot so one bad URL doesn't
 * fail the run.
 */
export async function fetchLandingPageSnapshot(
    url: string,
    opts: { fetchImpl?: FetchLike; timeoutMs?: number; now?: Date; renderPage?: RenderPage } = {},
): Promise<LandingPageSnapshot> {
    const fetchImpl = opts.fetchImpl ?? (globalThis.fetch as FetchLike);
    const now = opts.now ?? new Date();
    let snap: LandingPageSnapshot | undefined;
    let staticError: unknown;
    try {
        const res = await fetchImpl(url, {
            redirect: 'follow',
            signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
            headers: { 'user-agent': 'Mozilla/5.0 (compatible; CompetitorAdsMonitor/0.1)', accept: 'text/html' },
        });
        const html = await res.text();
        snap = buildSnapshot(url, html, now, { status: res.status, finalUrl: res.url || url });
    } catch (err) {
        staticError = err;
    }
    const needsRender = !snap || snap.text.length < MIN_STATIC_TEXT;
    if (needsRender && opts.renderPage) {
        try {
            const r = await opts.renderPage(url);
            const rendered = buildSnapshot(url, r.html, now, { status: r.status ?? snap?.status, finalUrl: r.finalUrl ?? url, rendered: true });
            if (!snap || rendered.text.length > snap.text.length) return rendered;
        } catch (err) {
            if (!snap) return failed(url, now, `${staticError instanceof Error ? staticError.message : staticError}; browser fallback: ${err instanceof Error ? err.message : err}`);
        }
    }
    return snap ?? failed(url, now, staticError);
}
