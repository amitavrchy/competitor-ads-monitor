import { Actor } from 'apify';
import type { MonitorState } from './types.js';

export interface StateStore {
    load(key: string): Promise<MonitorState | null>;
    save(key: string, state: MonitorState): Promise<void>;
}

/** KV keys allow [a-zA-Z0-9!-_.'()]; normalize user-provided stateKey. */
export function stateRecordKey(stateKey: string): string {
    const safe = stateKey.replace(/[^a-zA-Z0-9!\-_.'()]/g, '_').slice(0, 200);
    return `STATE-${safe}`;
}

function isMonitorState(v: unknown): v is MonitorState {
    return !!v && typeof v === 'object' && (v as MonitorState).version === 1 && typeof (v as MonitorState).ads === 'object';
}

/**
 * Persists state in a *named* key-value store so it survives across runs
 * (the default store is per-run on the Apify platform).
 */
export class ApifyKvStateStore implements StateStore {
    constructor(private readonly storeName: string) {}

    async load(key: string): Promise<MonitorState | null> {
        const store = await Actor.openKeyValueStore(this.storeName);
        const value = await store.getValue<unknown>(stateRecordKey(key));
        if (value == null) return null;
        if (!isMonitorState(value)) {
            // TODO: migrations when the state version bumps.
            throw new Error(`State "${key}" has an unknown format; refusing to overwrite. Use a new stateKey.`);
        }
        return value;
    }

    async save(key: string, state: MonitorState): Promise<void> {
        const store = await Actor.openKeyValueStore(this.storeName);
        await store.setValue(stateRecordKey(key), state);
    }
}

/** In-memory store for tests and dry runs. */
export class MemoryStateStore implements StateStore {
    readonly data = new Map<string, MonitorState>();
    async load(key: string) {
        return this.data.get(key) ?? null;
    }
    async save(key: string, state: MonitorState) {
        this.data.set(key, structuredClone(state));
    }
}
