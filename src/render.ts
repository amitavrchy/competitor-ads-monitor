import type { Browser } from 'playwright';
import type { RenderPage } from './snapshot.js';

export interface BrowserRenderer {
    render: RenderPage;
    close(): Promise<void>;
}

export interface RendererOptions {
    /** Returns a proxy URL (http://user:pass@host:port) or undefined for direct. */
    proxyUrl?: () => Promise<string | undefined>;
    timeoutMs?: number;
    /** Max concurrent pages. Default 2. */
    concurrency?: number;
}

/**
 * Lazily-launched headless Chromium used ONLY as a fallback for JS-rendered landing pages.
 * Playwright is imported on first use, so runs that never need it pay nothing.
 * One browser is created per distinct proxy URL (Chromium takes the proxy at launch).
 */
export function createBrowserRenderer(opts: RendererOptions = {}): BrowserRenderer {
    const browsers = new Map<string, Promise<Browser>>();
    let active = 0;
    const waiters: Array<() => void> = [];
    const limit = opts.concurrency ?? 2;

    async function acquire(): Promise<void> {
        if (active >= limit) await new Promise<void>((r) => waiters.push(r));
        active++;
    }
    function release(): void {
        active--;
        waiters.shift()?.();
    }

    async function browserFor(proxyUrl: string | undefined): Promise<Browser> {
        const key = proxyUrl ?? '<direct>';
        let b = browsers.get(key);
        if (!b) {
            b = (async () => {
                const { chromium } = await import('playwright');
                let proxy: { server: string; username?: string; password?: string } | undefined;
                if (proxyUrl) {
                    const u = new URL(proxyUrl);
                    proxy = {
                        server: `${u.protocol}//${u.host}`,
                        username: u.username ? decodeURIComponent(u.username) : undefined,
                        password: u.password ? decodeURIComponent(u.password) : undefined,
                    };
                }
                return chromium.launch({ headless: true, proxy, args: ['--no-sandbox'] });
            })();
            browsers.set(key, b);
        }
        return b;
    }

    return {
        async render(url) {
            await acquire();
            try {
                const browser = await browserFor(await opts.proxyUrl?.());
                const ctx = await browser.newContext({ locale: 'en-US', userAgent: undefined });
                try {
                    const page = await ctx.newPage();
                    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs ?? 30_000 });
                    // Give client-side rendering a moment; ignore networkidle timeouts (analytics keep it busy).
                    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
                    return { html: await page.content(), finalUrl: page.url(), status: res?.status() };
                } finally {
                    await ctx.close().catch(() => undefined);
                }
            } finally {
                release();
            }
        },
        async close() {
            const all = [...browsers.values()];
            browsers.clear();
            await Promise.all(all.map((b) => b.then((x) => x.close()).catch(() => undefined)));
        },
    };
}
