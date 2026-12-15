import { sendSlack } from './slack.js';
import type { FetchLike, NotificationBatch, PostOptions, SendResult } from './types.js';
import { sendWebhook } from './webhook.js';

export interface NotifyTargets {
    slackWebhookUrl?: string;
    webhookUrl?: string;
}

/** Fan out to all configured channels. Never throws. Skips when there's nothing to say. */
export async function notifyAll(targets: NotifyTargets, batch: NotificationBatch, fetchImpl: FetchLike = fetch, post: PostOptions = {}): Promise<SendResult[]> {
    if (batch.changes.length === 0) return [];
    const jobs: Array<Promise<SendResult>> = [];
    if (targets.slackWebhookUrl) jobs.push(sendSlack(targets.slackWebhookUrl, batch, fetchImpl, post));
    if (targets.webhookUrl) jobs.push(sendWebhook(targets.webhookUrl, batch, fetchImpl, post));
    // TODO: email digest channel (agency weekly summary).
    return Promise.all(jobs);
}

export { buildSlackPayload } from './slack.js';
export { buildWebhookPayload } from './webhook.js';
export type { PostOptions, NotificationBatch, SendResult, FetchLike } from './types.js';
