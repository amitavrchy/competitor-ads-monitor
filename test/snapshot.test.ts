import { describe, expect, it } from 'vitest';
import { buildSnapshot, extractLandingPageText, fetchLandingPageSnapshot, hashSnapshot } from '../src/snapshot.js';

const html = `<html><head><title> Acme  Pricing </title><meta name="description" content="Plans for everyone">
<style>.x{}</style></head><body><h1>Simple pricing</h1><h2>Pro plan</h2><p>Only $9/mo.</p>
<script>track()</script><noscript>enable js</noscript></body></html>`;

describe('extractLandingPageText', () => {
    it('extracts title, meta, headings and visible text only', () => {
        const page = extractLandingPageText(html);
        expect(page.title).toBe('Acme Pricing');
        expect(page.metaDescription).toBe('Plans for everyone');
        expect(page.headings).toEqual(['Simple pricing', 'Pro plan']);
        expect(page.text).toContain('Only $9/mo.');
        expect(page.text).not.toContain('track()');
        expect(page.text).not.toContain('enable js');
    });
});

describe('hashSnapshot', () => {
    it('is stable across whitespace/markup-only changes', () => {
        const reformatted = html.replace('<p>Only $9/mo.</p>', '<p>\n   Only   $9/mo.\n</p><!-- c -->');
        expect(hashSnapshot(extractLandingPageText(html))).toBe(hashSnapshot(extractLandingPageText(reformatted)));
    });
    it('changes when copy changes', () => {
        const changed = html.replace('$9', '$12');
        expect(hashSnapshot(extractLandingPageText(html))).not.toBe(hashSnapshot(extractLandingPageText(changed)));
    });
    it('is a sha256 hex digest', () => {
        expect(buildSnapshot('https://acme.com', html, new Date()).hash).toMatch(/^[a-f0-9]{64}$/);
    });
});

describe('fetchLandingPageSnapshot', () => {
    it('uses the injected fetch and records status', async () => {
        const fakeFetch = async () => new Response(html, { status: 200 });
        const snap = await fetchLandingPageSnapshot('https://acme.com/lp', { fetchImpl: fakeFetch });
        expect(snap.status).toBe(200);
        expect(snap.title).toBe('Acme Pricing');
    });
    it('never throws; records the error instead', async () => {
        const failing = async () => {
            throw new Error('ECONNRESET');
        };
        const snap = await fetchLandingPageSnapshot('https://acme.com/lp', { fetchImpl: failing });
        expect(snap.error).toBe('ECONNRESET');
        expect(snap.hash).toBe('');
    });
});
