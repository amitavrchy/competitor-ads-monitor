import { looksLikeDomain, toBareDomain } from './sources/types.js';

/**
 * A monitored target as typed by the user, split into the identifiers each source needs.
 *
 * Syntax (parts separated by `|`, order doesn't matter):
 *   - `hubspot.com`                    domain
 *   - `HubSpot`                        advertiser / company name
 *   - `AR16735076323512287233`         Google advertiser ID (repeatable)
 *   - `HubSpot|hubspot.com`            name + domain: LinkedIn uses the name, Google the domain
 *   - `Nike, Inc.|AR1673…|nike.com`    explicit IDs win over the domain for Google
 *   - `keyword:marketing automation`   LinkedIn keyword search (Google doesn't support keywords)
 *   - `domain:hubspot.com`             Google: every advertiser whose ads point at that domain (incl. resellers/partners)
 *
 * The raw string stays the state/scope key, so editing a target starts a fresh baseline for it.
 */
export interface ParsedTarget {
    raw: string;
    names: string[];
    domains: string[];
    advertiserIds: string[];
    keyword?: string;
    /** `domain:hubspot.com` — Google raw domain search (every advertiser whose ads point at the domain). */
    domainOnly?: boolean;
}

const GOOGLE_ADVERTISER_ID = /^AR\d{10,}$/;

export function isGoogleAdvertiserId(value: string): boolean {
    return GOOGLE_ADVERTISER_ID.test(value.trim());
}

export function parseTarget(raw: string): ParsedTarget {
    const t: ParsedTarget = { raw, names: [], domains: [], advertiserIds: [] };
    const kw = /^keyword:\s*(.+)$/i.exec(raw.trim());
    if (kw) {
        t.keyword = kw[1]!.trim();
        return t;
    }
    const dom = /^domain:\s*(\S+)$/i.exec(raw.trim());
    if (dom) {
        t.domains.push(toBareDomain(dom[1]!));
        t.domainOnly = true;
        return t;
    }
    for (const part of raw.split('|').map((p) => p.trim()).filter(Boolean)) {
        if (isGoogleAdvertiserId(part)) t.advertiserIds.push(part.toUpperCase());
        else if (looksLikeDomain(part) && !/\s/.test(part)) t.domains.push(toBareDomain(part));
        else t.names.push(part);
    }
    return t;
}

/** Second-level labels under which the registrable name sits one label deeper (bbc.co.uk → bbc). */
const MULTI_PART_SUFFIXES = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu', 'ltd', 'plc', 'or', 'ne', 'go']);

/**
 * Heuristic company name for a domain, used where a source can only search by name (LinkedIn):
 * take the registrable label (`www.shop.hubspot.com` → `hubspot`, `bbc.co.uk` → `bbc`) and turn
 * dashes into spaces (`monday-com.io` → `monday com`). LinkedIn's advertiser search is
 * case-insensitive, so casing doesn't matter. When the brand name differs from the domain
 * (e.g. `fb.com` → Meta) use the `Name|domain` override.
 */
export function deriveCompanyName(domain: string): string {
    const labels = toBareDomain(domain).split('.').filter(Boolean);
    if (labels.length <= 1) return labels[0] ?? domain;
    let idx = labels.length - 2;
    if (labels.length >= 3 && labels[labels.length - 1]!.length === 2 && MULTI_PART_SUFFIXES.has(labels[idx]!)) idx -= 1;
    return labels[idx]!.replace(/-/g, ' ');
}

const LEGAL_SUFFIXES = new Set([
    'inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'gmbh', 'ag', 'sa', 'sas', 'sarl', 'srl', 'spa',
    'bv', 'nv', 'plc', 'pty', 'kk', 'ab', 'as', 'oy', 'sl', 'llp', 'lp', 'group', 'holdings',
]);

/** Normalize an advertiser/company name for matching: lowercase, no accents/punctuation/legal suffixes. */
export function normalizeName(name: string): string {
    const words = name
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1]!)) words.pop();
    return words.join(' ');
}

/** "Hub Spot, Inc." → "hubspot" — for loose containment checks. */
export function compactName(name: string): string {
    return normalizeName(name).replace(/\s+/g, '');
}

/**
 * Does an ad library advertiser name belong to the searched company? LinkedIn's `accountOwner`
 * search is fuzzy ("Nike" also returns "Niken Patel", "Nike Ajao - CFO", "Transform With Nike").
 * - `exact`  : normalized names are equal ("Nike", "Nike, Inc." ✓).
 * - `loose`  : query appears on word boundaries ("Nike Running" ✓, "Niken Patel" ✗) — used only
 *              when a result page contains no exact match at all (e.g. query "Meta" vs "Meta Platforms").
 */
export function advertiserMatchesQuery(advertiserName: string | undefined, query: string, mode: 'exact' | 'loose' = 'loose'): boolean {
    if (!advertiserName) return false;
    const have = normalizeName(advertiserName);
    const want = normalizeName(query);
    if (!want) return true;
    return mode === 'exact' ? have === want : ` ${have} `.includes(` ${want} `);
}
