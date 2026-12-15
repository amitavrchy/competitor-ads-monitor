/**
 * Pure parsers/builders for the Google Ads Transparency Center internal RPC API.
 * No network here — see google-transparency.ts for the live flow, and
 * test/fixtures/google/ for real saved responses.
 *
 * Wire format: POST https://adstransparency.google.com/anji/_/rpc/<Service>/<Method>?authuser=
 * with body `f.req=<JSON>`; JSON objects use protobuf field numbers as keys.
 *
 * SearchService/SearchSuggestions  {"1": query, "2": maxAdvertisers, "3": maxDomains}
 *   → {"1": [{"1": {"1": name, "2": "AR…", "3": countryCode, "4": {"2": {"1": adCountLow, "2": adCountHigh}}}} | {"2": {"1": domain}}]}
 * SearchService/SearchCreatives    {"2": pageSize, "3": criteria, "4"?: pageToken, "7": context}
 *   criteria: {"12": {"1": domain, "2": true}} | {"13": {"1": ["AR…", …]}}, plus "8": [countryCriterionIds], "4": formatCode
 *   → {"1": [creative…], "2": nextPageToken, "4": approxTotal}
 *   creative: {"1": "AR…", "2": "CR…", "3": content, "4": formatCode (1 text, 2 image, 3 video),
 *              "6": {"1": firstShownEpochSec}, "7": {"1": lastShownEpochSec}, "12": advertiserName, "14": domain}
 *   content:  {"3": {"2": "<img src=…>"}} (archived image) | {"1": {"4": previewScriptUrl}} (rendered preview)
 * LookupService/GetCreativeById    {"1": "AR…", "2": "CR…", "5": context}
 *   → {"1": {"4": {"1": lastShown}, "5": [variation content…], "8": formatCode,
 *            "17": [{"1": countryCriterionId, "5": yyyymmddLastShown}], "22": {"1": advertiserName}}}
 */
import * as cheerio from 'cheerio';
import { normalizeText } from '../hash.js';
import { normalizeName } from '../targets.js';
import type { AdFormat } from '../types.js';
import { googleCriterionToRegion } from './geo.js';
import { epochSecondsToIso } from './types.js';

export const GOOGLE_BASE = 'https://adstransparency.google.com';
export const GOOGLE_RPC_BASE = `${GOOGLE_BASE}/anji/_/rpc`;
/** Request context the web UI sends ("7" / "5"): {1: 1, 2: 0, 3: viewer country criterion}. */
export const GOOGLE_RPC_CONTEXT = { 1: 1, 2: 0, 3: 2840 } as const;
export const GOOGLE_PAGE_SIZE = 40;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : undefined;
};

export function encodeRpcBody(request: unknown): string {
    return `f.req=${encodeURIComponent(JSON.stringify(request))}`;
}

// ---------------------------------------------------------------- suggestions

export interface GoogleAdvertiserSuggestion {
    name: string;
    advertiserId: string;
    country?: string;
    /** Upper bound of the ad count Google shows next to the suggestion. */
    adCount?: number;
}

export function buildSuggestionsRequest(query: string, maxAdvertisers = 50, maxDomains = 10) {
    return { 1: query, 2: maxAdvertisers, 3: maxDomains };
}

export function parseSuggestions(json: unknown): { advertisers: GoogleAdvertiserSuggestion[]; domains: string[] } {
    const advertisers: GoogleAdvertiserSuggestion[] = [];
    const domains: string[] = [];
    for (const item of arr(obj(json)?.['1'])) {
        const a = obj(obj(item)?.['1']);
        const d = obj(obj(item)?.['2']);
        if (a && str(a['1']) && str(a['2'])) {
            const counts = obj(obj(a['4'])?.['2']);
            advertisers.push({ name: str(a['1'])!, advertiserId: str(a['2'])!, country: str(a['3']), adCount: num(counts?.['2'] ?? counts?.['1']) });
        } else if (d && str(d['1'])) {
            domains.push(str(d['1'])!.toLowerCase());
        }
    }
    return { advertisers, domains };
}

/**
 * Advertisers whose normalized name equals the requested name ("Nike, Inc." ≙ "nike").
 * Google often has several legal entities with the same brand name (one per country); all
 * exact matches are monitored together, largest first.
 */
export function pickAdvertisers(suggestions: GoogleAdvertiserSuggestion[], name: string, max = 20): GoogleAdvertiserSuggestion[] {
    const wanted = normalizeName(name);
    if (!wanted) return [];
    const exact = suggestions.filter((s) => normalizeName(s.name) === wanted).sort((a, b) => (b.adCount ?? 0) - (a.adCount ?? 0));
    // Drop namesakes that are clearly a different business (e.g. a one-ad "Nike" in Kenya next to Nike, Inc. with 10,000+).
    const top = exact[0]?.adCount ?? 0;
    return exact.filter((s) => (s.adCount ?? 0) >= top * 0.02).slice(0, max);
}

// ---------------------------------------------------------------- search creatives

export type GoogleCriteria = { kind: 'domain'; domain: string } | { kind: 'advertisers'; advertiserIds: string[] };

export function buildSearchCreativesRequest(criteria: GoogleCriteria, regionCriteria: number[], pageSize: number, pageToken?: string) {
    const filter: Json =
        criteria.kind === 'domain' ? { 12: { 1: criteria.domain, 2: true } } : { 13: { 1: criteria.advertiserIds } };
    if (regionCriteria.length) filter['8'] = regionCriteria;
    const req: Json = { 2: pageSize, 3: filter, 7: GOOGLE_RPC_CONTEXT };
    if (pageToken) req['4'] = pageToken;
    return req;
}

export interface GoogleCreativeContent {
    imageUrls: string[];
    previewUrl?: string;
}

export interface GoogleCreativeSummary extends GoogleCreativeContent {
    advertiserId: string;
    creativeId: string;
    advertiserName?: string;
    domain?: string;
    formatCode?: number;
    firstShownAt?: string;
    lastShownAt?: string;
}

/** `<img src="…">` → URLs. */
export function extractImageUrls(html: string | undefined): string[] {
    if (!html) return [];
    return [...html.matchAll(/<img[^>]+src="([^"]+)"/gi)].map((m) => m[1]!.replace(/&amp;/g, '&'));
}

export function parseCreativeContent(content: unknown): GoogleCreativeContent {
    const c = obj(content);
    return {
        imageUrls: extractImageUrls(str(obj(c?.['3'])?.['2'])),
        previewUrl: str(obj(c?.['1'])?.['4']),
    };
}

export function parseSearchCreatives(json: unknown): { creatives: GoogleCreativeSummary[]; nextPageToken?: string; approxTotal?: number } {
    const root = obj(json) ?? {};
    const creatives: GoogleCreativeSummary[] = [];
    for (const raw of arr(root['1'])) {
        const c = obj(raw);
        const advertiserId = str(c?.['1']);
        const creativeId = str(c?.['2']);
        if (!c || !advertiserId || !creativeId) continue;
        creatives.push({
            advertiserId,
            creativeId,
            advertiserName: str(c['12']),
            domain: str(c['14']),
            formatCode: num(c['4']),
            firstShownAt: epochSecondsToIso(obj(c['6'])?.['1']),
            lastShownAt: epochSecondsToIso(obj(c['7'])?.['1']),
            ...parseCreativeContent(c['3']),
        });
    }
    return { creatives, nextPageToken: str(root['2']), approxTotal: num(root['4']) };
}

// ---------------------------------------------------------------- creative detail

export interface GoogleCreativeDetail {
    advertiserName?: string;
    formatCode?: number;
    lastShownAt?: string;
    variations: GoogleCreativeContent[];
    /** Lowercase ISO alpha-2 codes where the creative was shown. */
    regions: string[];
}

export function buildCreativeDetailRequest(advertiserId: string, creativeId: string) {
    return { 1: advertiserId, 2: creativeId, 5: GOOGLE_RPC_CONTEXT };
}

export function parseCreativeDetail(json: unknown): GoogleCreativeDetail {
    const d = obj(obj(json)?.['1']) ?? {};
    const regions = new Set<string>();
    for (const r of arr(d['17'])) {
        const id = num(obj(r)?.['1']);
        const code = id === undefined ? undefined : googleCriterionToRegion(id);
        if (code) regions.add(code);
    }
    return {
        advertiserName: str(obj(d['22'])?.['1']),
        formatCode: num(d['8']),
        lastShownAt: epochSecondsToIso(obj(d['4'])?.['1']),
        variations: arr(d['5']).map(parseCreativeContent),
        regions: [...regions].sort(),
    };
}

// ---------------------------------------------------------------- preview script

/**
 * The preview (`displayads-formats.googleusercontent.com/ads/preview/content.js`) is a JS
 * bundle that embeds the rendered ad as an escaped HTML string. Undo the JS escaping
 * (possibly nested) so the HTML and URLs can be read.
 */
export function decodePreviewScript(js: string): string {
    let s = js;
    for (let i = 0; i < 3; i++) {
        const next = s
            .replace(/\\x([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
            .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
            .replace(/\\([/=&"'])/g, '$1');
        if (next === s) break;
        s = next;
    }
    return s;
}

export interface GooglePreviewContent {
    headline?: string;
    body?: string;
    displayUrl?: string;
    /** Real click-through URL (from an `adurl=` parameter), when the preview contains one. */
    landingUrl?: string;
    youtubeVideoId?: string;
    imageUrls: string[];
}

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
const clean = (t: string) => normalizeText(t.replace(BIDI, ''));
const URLISH = /^(?:https?:\/\/)?(?:www\.)?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?:\/\S*)?$/u;

function unwrapAdUrl(value: string): string | undefined {
    let url: string;
    try {
        url = decodeURIComponent(value);
    } catch {
        return undefined;
    }
    // Click trackers can nest: …?adurl=https://tracker/?adurl=https://real
    for (let i = 0; i < 3; i++) {
        const inner = /[?&]adurl=(https?[^&]+)/.exec(url);
        if (!inner) break;
        try {
            url = decodeURIComponent(inner[1]!);
        } catch {
            break;
        }
    }
    return /^https?:\/\/[^/\s]+\.[^/\s]+/.test(url) ? url : undefined;
}

export function parsePreviewContent(js: string): GooglePreviewContent {
    const decoded = decodePreviewScript(js);
    const out: GooglePreviewContent = { imageUrls: [] };

    for (const m of decoded.matchAll(/[?&]adurl=(https?(?:%3A|:)[^&"'\s\\<>]+)/gi)) {
        const url = unwrapAdUrl(m[1]!);
        if (url && !/(^https?:\/\/)?[^/]*\b(google|googleadservices|doubleclick|googlesyndication)\.[a-z.]+\//i.test(url)) {
            out.landingUrl = url;
            break;
        }
    }
    out.youtubeVideoId = /(?:ytimg\.com\/vi|youtube\.com\/embed|youtube\.com\/watch\?v=)[/=]?([\w-]{11})/.exec(decoded)?.[1];
    out.imageUrls = [...new Set([...decoded.matchAll(/https:\/\/tpc\.googlesyndication\.com\/(?:archive\/)?simgad\/\d+/g)].map((m) => m[0]))];

    // Rendered ad HTML (text ads): headline in [role=heading], display URL in [role=text].
    const bodies = [...decoded.matchAll(/<body[^>]*>([\s\S]*?)<\/body>/gi)].map((m) => m[1]!);
    for (const body of bodies) {
        const $ = cheerio.load(`<div id="cam-root">${body}</div>`);
        $('script, style, template, noscript').remove();
        const heading = $('[role="heading"]').first();
        if (!out.headline && heading.length) out.headline = clean(heading.text()) || undefined;
        if (!out.displayUrl) {
            $('[role="text"]').each((_, el) => {
                const t = clean($(el).text());
                if (!out.displayUrl && URLISH.test(t)) out.displayUrl = t;
            });
        }
        if (!out.body) {
            const desc = clean($('[data-highlight-id="36"]').first().text());
            if (desc) out.body = desc;
        }
        if (!out.body && out.headline) {
            // Fallback: the longest standalone text block that isn't the headline or the URL.
            let best = '';
            $('div, span, p').each((_, el) => {
                const own = clean($(el).contents().filter((_, n) => n.type === 'text').text());
                if (own.length > best.length && own !== out.headline && own !== out.displayUrl) best = own;
            });
            if (best.length >= 25) out.body = best;
        }
    }
    return out;
}

export function googleFormat(code: number | undefined): AdFormat {
    switch (code) {
        case 1:
            return 'text';
        case 2:
            return 'image';
        case 3:
            return 'video';
        default:
            return 'unknown';
    }
}

/** Landing page for a text ad that only exposes a display URL: its host (the path is cosmetic). */
export function landingFromDisplayUrl(displayUrl: string | undefined): string | undefined {
    if (!displayUrl) return undefined;
    const host = displayUrl.replace(/^https?:\/\//i, '').split('/')[0]!;
    if (!/^[\p{L}\p{N}.-]+\.[\p{L}]{2,}$/u.test(host)) return undefined;
    try {
        return new URL(`https://${host}/`).toString();
    } catch {
        return undefined;
    }
}

export function googleAdLibraryUrl(advertiserId: string, creativeId: string, region?: string): string {
    const q = region && region !== 'anywhere' ? `?region=${region.toUpperCase()}` : '';
    return `${GOOGLE_BASE}/advertiser/${advertiserId}/creative/${creativeId}${q}`;
}
