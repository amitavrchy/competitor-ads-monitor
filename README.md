# Competitor Ads Monitor

An Apify actor that keeps watch on competitors' ads in the **Google Ads Transparency Center** and the **LinkedIn Ad Library**. It runs on a daily schedule, reports **only the ads that are new**, takes a **text snapshot of each ad's landing page**, and sends alerts to **Slack or any webhook**.

> Status: **MVP scaffold (v0.1)**. The pipeline runs end to end in mock/fixture mode. Live scraping of both sources is still stubbed (see [MVP status](#mvp-status)).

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
3. **Landing-page text snapshot** per ad (title, meta, headings, visible text, content hash). Agencies see what the competitor is pushing and when the offer changes. Most incumbents don't do this.
4. **Slack and generic-webhook notifications**, which plug into agency tooling (Zapier/Make/n8n, client Slack channels).
5. **Two sources in one monitor** (Google + LinkedIn), with the same normalized schema for both. This suits B2B agencies.

### Pricing (assumption, to validate)
- Pay-per-event on the Apify Store. For example, a small charge per monitored target per run plus a charge per new ad / landing-page snapshot. A daily schedule then turns into steady monthly usage.
- Set prices against the incumbents so a typical agency watchlist (10–30 competitors, daily) costs a predictable monthly amount.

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
| `targets` | string[] | — (required) | domains, advertiser names, or Google `AR…` IDs |
| `sources` | `google` \| `linkedin` [] | both | |
| `regions` | string[] | `["anywhere"]` | ISO country codes |
| `onlyNew` | bool | `true` | output only new ads |
| `snapshotLandingPages` | bool | `true` | |
| `notifyOnChanged` / `notifyOnRemoved` / `notifyOnFirstRun` | bool | `false` | |
| `slackWebhookUrl` | secret string | — | |
| `webhookUrl` | string | — | |
| `stateKey` | string | `default` | one key per client/watchlist |
| `stateStoreName` | string | `competitor-ads-monitor-state` | named KV store |
| `maxAdsPerTarget` | int | `100` | |
| `mockMode` | bool | `false` | fixture data, no live scraping |

The full schema is in `.actor/input_schema.json`. The output schema and views are in `.actor/dataset_schema.json`.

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
- Live mode needs browser binaries: `npx playwright install chromium`. The Apify Docker image (`.actor/Dockerfile`) already includes Chrome.
- Copy `.env.example` → `.env` for local overrides. Never commit secrets.

## MVP status

| Area | Status |
|---|---|
| Input parsing/validation, defaults | ✅ |
| Normalized `Ad` type + adapter interface | ✅ |
| Diffing (new/changed/removed, failure-safe) | ✅ tested |
| Landing-page snapshot (cheerio extraction + hash) | ✅ tested (plain HTTP; JS-rendered fallback TODO) |
| State in named KV store | ✅ |
| Slack + generic webhook payloads/sending | ✅ tested (no retries/HMAC yet) |
| Mock/fixture mode for full pipeline | ✅ |
| **Google Transparency live scraping** | ⏳ stub: Playwright skeleton, RPC interception TODO |
| **LinkedIn Ad Library live scraping** | ⏳ stub: Playwright skeleton, selectors TODO |
| Pay-per-event charging, proxy config, email digest | ⏳ TODO |

Run `grep -rn "TODO" src` to see the open items.
