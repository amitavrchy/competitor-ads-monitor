import type { AdChange } from '../types.js';
import { postJson, type FetchLike, type NotificationBatch, type PostOptions, type SendResult } from './types.js';

export const WEBHOOK_EVENT = 'competitor-ads-monitor.changes';
export const WEBHOOK_SCHEMA_VERSION = 1;

export interface WebhookChange {
    changeType: AdChange['changeType'];
    id: string;
    source: string;
    target: string;
    advertiserName: string;
    headline?: string;
    landingPageUrl?: string;
    adLibraryUrl?: string;
    changedFields?: string[];
    landingPageHash?: string;
    landingPageTitle?: string;
}

export function toWebhookChange(change: AdChange): WebhookChange {
    const ad = change.ad;
    const prev = change.previous;
    return {
        changeType: change.changeType,
        id: (ad?.id ?? prev?.id)!,
        source: (ad?.source ?? prev?.source)!,
        target: (ad?.target ?? prev?.target)!,
        advertiserName: (ad?.advertiserName ?? prev?.advertiserName)!,
        headline: ad?.headline ?? prev?.headline,
        landingPageUrl: ad?.landingPageUrl ?? prev?.landingPageUrl,
        adLibraryUrl: ad?.adLibraryUrl ?? prev?.adLibraryUrl,
        changedFields: change.changedFields,
        landingPageHash: ad?.landingPage?.hash || prev?.landingPageHash,
        landingPageTitle: ad?.landingPage?.title,
    };
}

export function buildWebhookPayload(batch: NotificationBatch) {
    return {
        event: WEBHOOK_EVENT,
        schemaVersion: WEBHOOK_SCHEMA_VERSION,
        stateKey: batch.summary.stateKey,
        runStartedAt: batch.summary.runStartedAt,
        totals: batch.summary.totals,
        failures: batch.summary.failures,
        changes: batch.changes.map(toWebhookChange),
    };
}

// TODO: optional HMAC signature header (X-CAM-Signature) with a user-supplied secret.
export function sendWebhook(url: string, batch: NotificationBatch, fetchImpl: FetchLike = fetch, post: PostOptions = {}): Promise<SendResult> {
    return postJson(url, buildWebhookPayload(batch), fetchImpl, 'webhook', post);
}
