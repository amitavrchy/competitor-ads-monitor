# Competitor Ads Monitor

An Apify actor that keeps watch on competitors' ads in the **Google Ads Transparency Center** and the **LinkedIn Ad Library**. It runs on a daily schedule, reports **only the ads that are new**, takes a **text snapshot of the landing page when the library exposes a landing URL**, and sends alerts to **Slack or any webhook**.

> Status: **v0.1, live**. Both sources scrape real ads without login (see [Live verification](#live-verification)), with proxy support, retries, only-new diffing, landing-page snapshots when a landing URL is available (with Playwright fallback), Slack/webhook alerts with retries and pay-per-event charging hooks.

---

## Business brief

_Source: product owner (Arafat Mannan). Lines marked **assumption** were added during scaffolding and still need to be validated._

### Demand
- Rated potential: **medium**.
- The Google ad-library niche on Apify is proven but concentrated. [SolidCode's ads-transparency-scraper](https://apify.com/solidcode/ads-transparency-scraper) has **~3K total users and 541 MAU**.
- Most new entrants stall at **~15 users / 8 MAU**, so 2–3 incumbents hold the pool. A plain "me-too" scraper won't win share.
- One competitor already offers **"only new ads" alerts**, so that feature alone is not enough to stand out.

### Wedge / differentiation
The target is **agencies that use the actor again and again**, not one-off scrapes. We win on the monitoring workflow, not on raw extraction:
1. **Daily monitoring** of a watchlist of advertisers/domains, with persistent state per client (`stateKey`).
2. **"Only new" diffing**, plus optional *changed* and *removed* detection. A failed scrape never shows up as "all ads removed".
3. **Landing-page text snapshot** when a landing URL is available (title, meta, headings, visible text, content hash). Agencies see what the competitor is pushing and when the offer changes. Google and LinkedIn do not expose a destination URL on every ad; those records still include creative metadata, and `landingPage` stays empty.
4. **Slack and generic-webhook notifications**, which plug into agency tooling (Zapier/Make/n8n, client Slack channels).
5. **Two sources in one monitor** (Google + LinkedIn), with the same normalized schema for both. This suits B2B agencies.

### Pricing
- Pay-per-event on the Apify Store. The charging hooks are implemented (`Actor.charge`, only on the platform) and the event definitions are in `.actor/pay_per_event.json`:

  | Event | Charged when | Price |
  |---|---|---|
  | `target-monitored` | one (source, target) fetched successfully in a run | $0.020 |
  | `new-ad` | an ad not seen before for this `stateKey` | $0.003 |
  | `landing-page-snapshot` | one landing page snapshotted successfully | $0.002 |

- Example: 20 competitors × 2 sources daily ≈ 40 × $0.02 = $0.80/day for targets, plus new ads/snapshots (typically a few dozen/day ≈ $0.10–0.30). That is ≈ $27–33/month. Residential proxy traffic is extra and depends on Apify usage billing.
- Whether `.actor/pay_per_event.json` is picked up depends on your Apify CLI version; otherwise enter the same events in the Console under Monetization. Failed scopes are never charged. Landing-page snapshots are charged only when a landing URL exists and the snapshot succeeds.

### Revenue scenario (illustrative assumption, not a forecast)
- If we reach ~10–20% of the incumbent's MAU (≈50–100 MAU), and ~20–30% of those are agencies on daily schedules, then recurring usage comes from a few dozen accounts. That fits the **"medium"** rating: a meaningful side revenue stream, not a flagship.
- Revenue depends on **repeat usage** (schedules), not on the number of new users. Retention features (state, alerts, snapshots) are what make the money.

### Priority / positioning
- If only one Apify actor gets built, build the **ATS jobs feed (#1) first**. This project is **#2**.

### Risks
- **Fragile sources**: Google's Transparency Center uses an internal RPC API, and LinkedIn's markup changes often. Both need live reverse-engineering and ongoing maintenance.
- **Anti-bot / rate limiting**: residential proxies are likely needed, which raises the cost per run.
- **Strong incumbents**: they have reviews, Store ranking, and already offer "only new" alerts.
- **ToS / legal**: both libraries are public transparency tools, but automated access may still conflict with their terms. Review before launch.
- **Name → advertiser resolution**: mapping a domain to a LinkedIn company or a Google advertiser ID is not always clean.

---

## How it works

```
targets × sources ──► SourceAdapter.fetchAds() ──► normalized Ad[]
                                                     │
                                (optional) snapshot landing pages (title/meta/headings/text + sha256)
                                                     │
          named KV store ◄── state.ts ◄── diff.ts (new / changed / removed / unchanged)
                                                     │
                     dataset (Actor.pushData) ◄──────┼──────► notify/ (Slack blocks, generic webhook JSON)
```

- **First run** for a `stateKey` stores a baseline and sends no alerts (override with `notifyOnFirstRun`).
- **Removed** ads are only counted for (source, target) pairs that were fetched successfully this run.

## Input (summary)

| Field | Type | Default | Notes |
|---|---|---|---|
| `targets` | string[] | — (required) | see [Target syntax](#target-syntax) |
| `sources` | `google` \| `linkedin` [] | both | |
| `regions` | string[] | `["anywhere"]` | ISO country codes |
| `onlyNew` | bool | `true` | output only new ads |
| `snapshotLandingPages` | bool | `true` | snapshot only ads that expose a landing URL |
| `notifyOnChanged` / `notifyOnRemoved` / `notifyOnFirstRun` | bool | `false` | |
| `slackWebhookUrl` | secret string | — | |
| `webhookUrl` | string | — | |
| `stateKey` | string | `default` | one key per client/watchlist |
| `stateStoreName` | string | `competitor-ads-monitor-state` | named KV store |
| `maxAdsPerTarget` | int | `100` | per source and target; hitting it marks the scope *incomplete* (no removals computed) |
| `proxyConfiguration` | proxy object | none (direct) | Apify Proxy / custom proxy URLs, used for ad libraries **and** landing pages. **RESIDENTIAL recommended in production** |
| `renderLandingPages` | bool | `true` | re-load a landing page in headless Chromium when its static HTML has < 200 chars of body text |
| `mockMode` | bool | `false` | fixture data, no live scraping |

The full input schema is in `.actor/input_schema.json`. Output locations are in `.actor/output_schema.json`; dataset fields and views are in `.actor/dataset_schema.json`.

## Output

Each dataset item is one ad change (`new`, `changed`, `removed`, or `unchanged` when `onlyNew` is false). Typical fields: `id`, `source`, `advertiserName`, `format`, `headline`, `body`, `landingPageUrl`, `adLibraryUrl`, `mediaUrls`, `changeType`, `stateKey`. `landingPage` is filled only when a landing URL was available and the snapshot succeeded.

```json
{
  "id": "google:CR13577392942741454849",
  "source": "google",
  "advertiserName": "Hubspot, Inc.",
  "format": "text",
  "headline": "Free Email Signature Generator",
  "body": "Create a free branded email signature for your business or team.",
  "displayUrl": "www.hubspot.com/",
  "landingPageUrl": "https://www.hubspot.com/",
  "landingPageUrlInferred": true,
  "changeType": "new",
  "stateKey": "default"
}
```

The run summary (`totals`, `failures`, `incompleteScopes`, `charged`) is stored in the default key-value store as `RUN_SUMMARY`.

### Target syntax

Parts are separated by `|` (order irrelevant). The raw string is the state key for the scope, so editing a target starts a new baseline for it.

| Target | Google | LinkedIn |
|---|---|---|
| `hubspot.com` | looks up advertiser accounts named like the domain's brand (`hubspot`), exact-name matches only; falls back to a domain search | account-owner search for the derived name `hubspot` |
| `Nike` or `Nike\|nike.com` | advertiser(s) named `Nike` (Google resolves names via SearchSuggestions; namesakes with <2% of the top entity's ads are dropped) | account-owner search `Nike` |
| `AR16735076323512287233` | that advertiser | skipped (no name) unless combined: `Nike\|AR…` |
| `domain:hubspot.com` | raw domain search: every advertiser whose ads point at the domain (includes resellers/partners) | derived name |
| `keyword:crm software` | skipped (not supported) | keyword search |

Company-name heuristic for domains (LinkedIn): registrable label, dashes → spaces (`www.shop.hubspot.com` → `hubspot`, `bbc.co.uk` → `bbc`). When the brand differs from the domain use `Name|domain`. LinkedIn's search is fuzzy, so results are filtered to advertisers whose normalized name equals the query (or, if none does, contains it on word boundaries).

## Setup & run

Requires Node **>= 22.15**.

```bash
npm install            # Playwright browsers are NOT downloaded automatically
npm run build
npm test               # vitest, no network
npm run start:mock     # runs the actor locally with fixture data (CAM_MOCK_MODE=1)
```

- With no `INPUT.json`, `start:mock` monitors `hubspot.com` and `Salesforce`. Run it twice to see the stored state at work. Data goes to `./storage/` (gitignored).
- To use custom input locally, create `storage/key_value_stores/default/INPUT.json`.
- `npm run start:dev` runs the TypeScript directly with `tsx`.
- Only the landing-page fallback needs a browser: `npx playwright install chromium` locally; the Apify Docker image already includes it. Google/LinkedIn scraping itself is plain HTTP (via [`impit`](https://www.npmjs.com/package/impit), which impersonates Chrome's TLS fingerprint).
- Live run: write `storage/key_value_stores/default/INPUT.json` (e.g. `{"targets":["hubspot.com"],"maxAdsPerTarget":10,"stateKey":"t"}`), `npm run build && node dist/main.js`, then read `storage/datasets/default`. Run it twice: the second run reports 0 new ads.
- Copy `.env.example` → `.env` for local overrides. Never commit secrets.

## Status

| Area | Status |
|---|---|
| Input parsing/validation, defaults, proxy input | ✅ |
| Diffing (new/changed/removed, failure-safe, incomplete-scope-safe) | ✅ tested |
| **Google Transparency live scraping** (internal RPC: SearchSuggestions → SearchCreatives (+token paging) → GetCreativeById → preview script) | ✅ live-verified, parser tests on saved real responses |
| **LinkedIn Ad Library live scraping** (public search HTML + pagination fragments + detail pages) | ✅ live-verified, parser tests on saved real pages |
| Proxy (Apify Proxy / custom), retries with backoff, per-host throttling, block detection | ✅ tested (proxy path only exercised locally with no proxy) |
| Landing-page snapshot, Playwright fallback for JS pages | ✅ tested + verified against a local JS-rendered page |
| Slack + generic webhook with retry/backoff (429/5xx) | ✅ tested against a local HTTP server |
| Pay-per-event hooks (`Actor.charge`) | ✅ implemented, **unverified on the platform** |
| Webhook HMAC signing, email digest | ⏳ TODO |

## Live verification

Original live check on 2026-12-15 from a developer machine without proxy, `targets: ["hubspot.com", "Nike|nike.com"]`, both sources, `maxAdsPerTarget: 10`:

- **Google**: 10 + 10 real ads (`Hubspot, Inc.` AR10072600183532683265: text/video; `Nike, Inc.` AR16735076323512287233: text/image/video) with creative IDs, first/last shown dates, regions, media URLs, preview URLs; headline/body/display URL for text ads, landing URL for video ads.
- **LinkedIn**: 10 HubSpot ads and 6 Nike ads (all that exist; the fuzzy search also returned 51 ads from other advertisers, which were filtered out) with advertiser name/ID, format, headline, body, CTA, "paid by", media URLs and, where LinkedIn shows them, impressions, run dates, targeting, destination URL.
- A **second run with the same `stateKey` reported 0 new / 40 unchanged**.
- LinkedIn answered some detail requests with HTTP 429 at first; backoff retries recovered them.

Parser refresh on 2026-12-23: Google text-ad previews now carry copy in a `data-p` attribute on `<c-wiz>` (several layouts, including local/search ads). The parser reads those payloads, video `adData` headline/body/destination fields, and GetCreativeById preview variations that SearchCreatives omitted in favour of a screenshot. LinkedIn destination URLs are taken from linked creative image/headline/CTA anchors or commentary links when the Ad Library renders them.

Smoke run the same day (`maxAdsPerTarget: 10`, no proxy): Google HubSpot 6/10 ads with headline, body and a landing URL (the other 4 were screenshot-only text ads); Google Nike 7/10 headlines, 10/10 bodies, 7/10 inferred landing URLs; Google Salesforce 0/10 copy because every sampled creative was screenshot-only with no preview script. LinkedIn HubSpot 10/10 headline and body, 3/10 landing URLs.

## Known limitations

- **Anti-bot**: both sites worked without a proxy at this volume, but Google redirects flagged IPs to a CAPTCHA (`/sorry`) and LinkedIn answers 429/999/auth-wall under load. Large watchlists and datacenter IPs need **RESIDENTIAL proxies**; failures are reported per (source, target) and never treated as removals.
- Both sources use **undocumented endpoints/markup** and can change without notice. Parsers fail loudly (error instead of empty result) when the layout is unrecognized.
- **Google**: the list API has no landing URL. Video previews usually include the real click-through URL. Text ads usually expose only a display URL, so the landing page is *inferred* as its host (`landingPageUrlInferred: true`). Some text ads are stored only as a screenshot and have no machine-readable headline or body. Image ads typically have a creative image and no headline or landing URL. A snapshot is taken only when a landing URL (real or inferred) is available. A bare-domain target monitors the brand's own advertiser accounts by name; use `domain:` for the raw domain search.
- **LinkedIn**: no region filter beyond impression-share data (EU only); run dates, targeting and destination URL appear only on some ads. Many detail pages render the CTA as a non-clickable button and omit the landing URL, so those ads have headline/body but no snapshot. Impressions are buckets as shown by LinkedIn.
- A scope that hits `maxAdsPerTarget` is reported in `incompleteScopes` and **removals are not computed** for it.
- Snapshots re-fetch every available landing page every run (no per-URL cache yet). Ads without a landing URL are not snapshotted.
- ToS/legal review is still open.
