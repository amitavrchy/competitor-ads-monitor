import type { AdChange } from '../types.js';
import { postJson, type FetchLike, type NotificationBatch, type PostOptions, type SendResult } from './types.js';

/** Slack allows max 50 blocks per message; keep headroom for header/summary/footer. */
export const SLACK_MAX_AD_BLOCKS = 40;

const EMOJI: Record<AdChange['changeType'], string> = { new: ':new:', changed: ':pencil2:', removed: ':wastebasket:' };

/** Escape Slack mrkdwn control characters. */
export function escapeSlack(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function truncate(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function formatChangeLine(change: AdChange): string {
    const ad = change.ad;
    const prev = change.previous;
    const source = ad?.source ?? prev?.source ?? '?';
    const advertiser = escapeSlack(ad?.advertiserName ?? prev?.advertiserName ?? '?');
    const headline = escapeSlack(truncate(ad?.headline ?? prev?.headline ?? '(no headline)', 150));
    const link = ad?.adLibraryUrl ?? prev?.adLibraryUrl;
    const landing = ad?.landingPageUrl ?? prev?.landingPageUrl;
    let line = `${EMOJI[change.changeType]} *${change.changeType.toUpperCase()}* · ${source} · *${advertiser}*\n${headline}`;
    if (change.changedFields?.length) line += `\n_changed: ${change.changedFields.join(', ')}_`;
    const links = [link && `<${link}|View ad>`, landing && `<${landing}|Landing page>`].filter(Boolean);
    if (links.length) line += `\n${links.join(' · ')}`;
    if (ad?.landingPage?.title) line += `\n> ${escapeSlack(truncate(ad.landingPage.title, 120))}`;
    return line;
}

export function buildSlackPayload(batch: NotificationBatch): { text: string; blocks: unknown[] } {
    const { summary, changes } = batch;
    const counts = { new: 0, changed: 0, removed: 0 };
    for (const c of changes) counts[c.changeType]++;
    const headline = `Competitor ads: ${counts.new} new, ${counts.changed} changed, ${counts.removed} removed`;

    const blocks: unknown[] = [
        { type: 'header', text: { type: 'plain_text', text: truncate(headline, 150) } },
        {
            type: 'context',
            elements: [
                {
                    type: 'mrkdwn',
                    text: escapeSlack(`Monitor "${summary.stateKey}" · ${summary.targets.length} target(s) · ${summary.sources.join(', ')}`),
                },
            ],
        },
        { type: 'divider' },
    ];
    for (const change of changes.slice(0, SLACK_MAX_AD_BLOCKS)) {
        blocks.push({ type: 'section', text: { type: 'mrkdwn', text: truncate(formatChangeLine(change), 3000) } });
    }
    if (changes.length > SLACK_MAX_AD_BLOCKS) {
        blocks.push({
            type: 'context',
            elements: [{ type: 'mrkdwn', text: `…and ${changes.length - SLACK_MAX_AD_BLOCKS} more. See the run dataset for the full list.` }],
        });
    }
    if (summary.failures.length) {
        blocks.push({
            type: 'context',
            elements: [{ type: 'mrkdwn', text: `:warning: ${summary.failures.length} source/target fetch(es) failed this run.` }],
        });
    }
    return { text: headline, blocks };
}

export function sendSlack(url: string, batch: NotificationBatch, fetchImpl: FetchLike = fetch, post: PostOptions = {}): Promise<SendResult> {
    return postJson(url, buildSlackPayload(batch), fetchImpl, 'slack', post);
}
