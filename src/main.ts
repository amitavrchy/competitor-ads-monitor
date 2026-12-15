import { Actor, ActorInputError, log } from 'apify';
import { InputError, parseInput } from './input.js';
import { runMonitor } from './pipeline.js';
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
    });

    const result = await runMonitor(input, {
        stateStore: new ApifyKvStateStore(input.stateStoreName),
        log,
    });

    if (result.records.length) await Actor.pushData(result.records);
    await Actor.setValue('RUN_SUMMARY', result.summary);
    log.info('Run finished', { ...result.summary.totals, notifications: result.notifications.length, failures: result.summary.failures.length });
    // TODO: Actor.charge() pay-per-event hooks (per monitored target / per new ad).
    await Actor.exit();
} catch (err) {
    if (err instanceof InputError) await Actor.fail(`Invalid input: ${err.message}`);
    else throw err;
}
