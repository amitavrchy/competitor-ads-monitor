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

describe('fetchLandingPageSnapshot browser fallback', () => {
    const shell = '<html><head><title>App</title></head><body><div id="root"></div></body></html>';
    const rendered = `<html><head><title>App</title></head><body><h1>Real heading</h1><p>${'Rendered body text. '.repeat(20)}</p></body></html>`;

    it('uses the rendered DOM when static HTML has no body text', async () => {
        const snap = await fetchLandingPageSnapshot('https://spa.test', {
            fetchImpl: async () => new Response(shell),
            renderPage: async () => ({ html: rendered, finalUrl: 'https://spa.test/', status: 200 }),
        });
        expect(snap.rendered).toBe(true);
        expect(snap.headings).toEqual(['Real heading']);
        expect(snap.hash).toMatch(/^[a-f0-9]{64}$/);
    });
    it('does not launch the browser when static text is sufficient', async () => {
        let rendered = 0;
        const snap = await fetchLandingPageSnapshot('https://static.test', {
            fetchImpl: async () => new Response(`<body><p>${'Plenty of static copy. '.repeat(20)}</p></body>`),
            renderPage: async () => (rendered++, { html: '' }),
        });
        expect(rendered).toBe(0);
        expect(snap.rendered).toBeUndefined();
    });
    it('renders when the plain fetch itself fails (bot wall / TLS), and reports both errors if both fail', async () => {
        const ok = await fetchLandingPageSnapshot('https://x.test', { fetchImpl: async () => Promise.reject(new Error('reset')), renderPage: async () => ({ html: rendered }) });
        expect(ok.rendered).toBe(true);
        const bad = await fetchLandingPageSnapshot('https://x.test', { fetchImpl: async () => Promise.reject(new Error('reset')), renderPage: async () => Promise.reject(new Error('no chromium')) });
        expect(bad.error).toMatch(/reset.*no chromium/);
    });
    it('keeps the static snapshot if the browser fails', async () => {
        const snap = await fetchLandingPageSnapshot('https://spa.test', { fetchImpl: async () => new Response(shell), renderPage: async () => Promise.reject(new Error('boom')) });
        expect(snap.error).toBeUndefined();
        expect(snap.rendered).toBeUndefined();
    });
});
