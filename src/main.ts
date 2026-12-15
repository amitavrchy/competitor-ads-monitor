import { Actor, ActorInputError, log } from 'apify';
import { createHttpClient, type ProxyUrlProvider } from './http.js';
import { InputError, parseInput } from './input.js';
import { runMonitor, type ChargeEvent } from './pipeline.js';
import { createBrowserRenderer } from './render.js';
import { ApifyKvStateStore } from './state.js';

await Actor.init();

/** Apify SDK v4 throws when INPUT is missing (common in local runs); treat as empty. */
async function readInput(): Promise<unknown> {
    try {
        return (await Actor.getInput()) ?? {};
    } catch (err) {
        if (err instanceof ActorInputError && (err as { code?: string }).code === 'NOT_FOUND') return {};
        throw err;
    }
}

/**
 * Pay-per-event charging. Locally (no pricing / not on the platform) Actor.charge is a no-op or
 * throws; neither may fail a run, so everything is guarded.
 */
async function chargeEvent(event: ChargeEvent, count: number): Promise<void> {
    await Actor.charge({ eventName: event, count });
}

try {
    const raw = (await readInput()) as Record<string, unknown>;
    // Local convenience: with no INPUT.json and CAM_MOCK_MODE=1, demo against example targets.
    const fallback = process.env.CAM_MOCK_MODE === '1' && !raw.targets ? { targets: ['hubspot.com', 'Salesforce'] } : {};
    const input = parseInput({ ...fallback, ...raw });
    log.info('Starting competitor-ads-monitor', {
        targets: input.targets.length,
        sources: input.sources,
        mockMode: input.mockMode,
        stateKey: input.stateKey,
        proxy: !!input.proxyConfiguration,
    });

    let proxyUrl: ProxyUrlProvider | undefined;
    if (input.proxyConfiguration && !input.mockMode) {
        const proxy = await Actor.createProxyConfiguration(input.proxyConfiguration);
        if (proxy) proxyUrl = async () => proxy.newUrl();
    }
    const httpFetch = input.mockMode
        ? undefined
        : createHttpClient({
              proxyUrl,
              // Polite spacing per host; Google/LinkedIn are the strict ones.
              hostIntervalMs: (host) => (/adstransparency\.google\.com|googleusercontent|linkedin\.com/.test(host) ? 800 : 300),
              log,
          });
    const renderer = input.mockMode || !input.snapshotLandingPages || !input.renderLandingPages ? undefined : createBrowserRenderer({ proxyUrl });

    try {
        const result = await runMonitor(input, {
            stateStore: new ApifyKvStateStore(input.stateStoreName),
            log,
            httpFetch,
            renderPage: renderer?.render,
            // Locally there is nothing to charge; only report charges that really happened.
            charge: Actor.isAtHome() ? chargeEvent : undefined,
        });

        if (result.records.length) await Actor.pushData(result.records);
        await Actor.setValue('RUN_SUMMARY', result.summary);
        log.info('Run finished', {
            ...result.summary.totals,
            notifications: result.notifications.length,
            failures: result.summary.failures.length,
            incomplete: result.summary.incompleteScopes.length,
            charged: result.summary.charged,
        });
        if (result.summary.failures.length && result.summary.failures.length >= input.targets.length * input.sources.length) {
            await Actor.fail('Every (source, target) fetch failed — see log. State was left untouched for failed scopes.');
        } else {
            await Actor.exit();
        }
    } finally {
        await renderer?.close();
    }
} catch (err) {
    if (err instanceof InputError) await Actor.fail(`Invalid input: ${err.message}`);
    else throw err;
}
