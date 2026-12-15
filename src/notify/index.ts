import { sendSlack } from './slack.js';
import type { FetchLike, NotificationBatch, SendResult } from './types.js';
import { sendWebhook } from './webhook.js';

export interface NotifyTargets {
    slackWebhookUrl?: string;
    webhookUrl?: string;
}

/** Fan out to all configured channels. Never throws. Skips when there's nothing to say. */
export async function notifyAll(targets: NotifyTargets, batch: NotificationBatch, fetchImpl: FetchLike = fetch): Promise<SendResult[]> {
    if (batch.changes.length === 0) return [];
    const jobs: Array<Promise<SendResult>> = [];
    if (targets.slackWebhookUrl) jobs.push(sendSlack(targets.slackWebhookUrl, batch, fetchImpl));
    if (targets.webhookUrl) jobs.push(sendWebhook(targets.webhookUrl, batch, fetchImpl));
    // TODO: email digest channel (agency weekly summary).
    return Promise.all(jobs);
}

export { buildSlackPayload } from './slack.js';
export { buildWebhookPayload } from './webhook.js';
export type { NotificationBatch, SendResult, FetchLike } from './types.js';
