import { SOURCE_NAMES, type SourceName } from './types.js';

export interface ActorInput {
    /** Advertiser names, advertiser IDs, or domains (e.g. "hubspot.com"). */
    targets: string[];
    sources: SourceName[];
    /** ISO 3166-1 alpha-2 region codes, or "anywhere". */
    regions: string[];
    /** Only emit/notify ads that were not seen in previous runs. */
    onlyNew: boolean;
    snapshotLandingPages: boolean;
    notifyOnChanged: boolean;
    notifyOnRemoved: boolean;
    slackWebhookUrl?: string;
    webhookUrl?: string;
    /** Named key-value store key under which diff state is kept. */
    stateKey: string;
    stateStoreName: string;
    maxAdsPerTarget: number;
    /** Use bundled fixtures instead of live scraping. */
    mockMode: boolean;
    /** Send notifications even on the very first run (baseline). */
    notifyOnFirstRun: boolean;
    /** Apify proxy configuration input (passed to Actor.createProxyConfiguration). Undefined = direct connection. */
    proxyConfiguration?: ProxyConfigurationInput;
    /** Re-render landing pages in Playwright when their static HTML has no body text. */
    renderLandingPages: boolean;
}

export interface ProxyConfigurationInput {
    useApifyProxy?: boolean;
    apifyProxyGroups?: string[];
    apifyProxyCountry?: string;
    proxyUrls?: string[];
}

export const DEFAULT_INPUT: Omit<ActorInput, 'targets'> = {
    sources: ['google', 'linkedin'],
    regions: ['anywhere'],
    onlyNew: true,
    snapshotLandingPages: true,
    notifyOnChanged: false,
    notifyOnRemoved: false,
    stateKey: 'default',
    stateStoreName: 'competitor-ads-monitor-state',
    maxAdsPerTarget: 100,
    mockMode: false,
    notifyOnFirstRun: false,
    renderLandingPages: true,
};

export class InputError extends Error {}

function asStringArray(value: unknown, field: string): string[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new InputError(`"${field}" must be an array`);
    return value
        .map((v) => (typeof v === 'string' ? v : (v as { url?: string })?.url ?? String(v)))
        .map((v) => v.trim())
        .filter(Boolean);
}

function optionalUrl(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string') throw new InputError(`"${field}" must be a string`);
    try {
        const u = new URL(value);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('bad protocol');
    } catch {
        throw new InputError(`"${field}" must be a valid http(s) URL`);
    }
    return value;
}

function parseProxy(value: unknown): ProxyConfigurationInput | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'object' || Array.isArray(value)) throw new InputError('"proxyConfiguration" must be an object');
    const v = value as Record<string, unknown>;
    const out: ProxyConfigurationInput = {};
    if (typeof v.useApifyProxy === 'boolean') out.useApifyProxy = v.useApifyProxy;
    if (Array.isArray(v.apifyProxyGroups)) out.apifyProxyGroups = v.apifyProxyGroups.map(String);
    if (typeof v.apifyProxyCountry === 'string' && v.apifyProxyCountry) out.apifyProxyCountry = v.apifyProxyCountry;
    if (Array.isArray(v.proxyUrls)) out.proxyUrls = v.proxyUrls.map(String).filter(Boolean);
    return out.useApifyProxy || out.proxyUrls?.length ? out : undefined;
}

/** Validate raw actor input and apply defaults (the platform applies schema defaults, local runs don't). */
export function parseInput(raw: unknown, env: NodeJS.ProcessEnv = process.env): ActorInput {
    const r = (raw ?? {}) as Record<string, unknown>;
    const targets = [...new Set(asStringArray(r.targets, 'targets'))];
    if (targets.length === 0) throw new InputError('"targets" must contain at least one advertiser or domain');

    const sourcesRaw = r.sources === undefined ? DEFAULT_INPUT.sources : asStringArray(r.sources, 'sources');
    const sources = sourcesRaw.map((s) => s.toLowerCase()) as SourceName[];
    for (const s of sources) {
        if (!SOURCE_NAMES.includes(s)) throw new InputError(`Unknown source "${s}". Allowed: ${SOURCE_NAMES.join(', ')}`);
    }
    if (sources.length === 0) throw new InputError('"sources" must not be empty');

    const regions = r.regions === undefined ? DEFAULT_INPUT.regions : asStringArray(r.regions, 'regions');
    const bool = (k: keyof ActorInput, d: boolean) => (typeof r[k] === 'boolean' ? (r[k] as boolean) : d);
    const maxAds = typeof r.maxAdsPerTarget === 'number' && r.maxAdsPerTarget > 0 ? Math.floor(r.maxAdsPerTarget) : DEFAULT_INPUT.maxAdsPerTarget;

    return {
        targets,
        sources: [...new Set(sources)],
        regions: regions.length ? regions.map((x) => x.toLowerCase()) : DEFAULT_INPUT.regions,
        onlyNew: bool('onlyNew', DEFAULT_INPUT.onlyNew),
        snapshotLandingPages: bool('snapshotLandingPages', DEFAULT_INPUT.snapshotLandingPages),
        notifyOnChanged: bool('notifyOnChanged', DEFAULT_INPUT.notifyOnChanged),
        notifyOnRemoved: bool('notifyOnRemoved', DEFAULT_INPUT.notifyOnRemoved),
        notifyOnFirstRun: bool('notifyOnFirstRun', DEFAULT_INPUT.notifyOnFirstRun),
        slackWebhookUrl: optionalUrl(r.slackWebhookUrl ?? env.SLACK_WEBHOOK_URL, 'slackWebhookUrl'),
        webhookUrl: optionalUrl(r.webhookUrl ?? env.WEBHOOK_URL, 'webhookUrl'),
        stateKey: typeof r.stateKey === 'string' && r.stateKey.trim() ? r.stateKey.trim() : DEFAULT_INPUT.stateKey,
        stateStoreName:
            typeof r.stateStoreName === 'string' && r.stateStoreName.trim() ? r.stateStoreName.trim() : DEFAULT_INPUT.stateStoreName,
        maxAdsPerTarget: maxAds,
        renderLandingPages: bool('renderLandingPages', DEFAULT_INPUT.renderLandingPages),
        proxyConfiguration: parseProxy(r.proxyConfiguration),
        mockMode: env.CAM_MOCK_MODE === '1' || bool('mockMode', DEFAULT_INPUT.mockMode),
    };
}
