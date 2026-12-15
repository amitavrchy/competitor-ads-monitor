# CLAUDE.md — competitor-ads-monitor

## What this is
An Apify actor (TypeScript, ESM, Apify SDK v4 + Crawlee v4 + Playwright) that **monitors** competitor ads from the Google Ads Transparency Center and the LinkedIn Ad Library. It is a monitor, not a one-off scraper: daily schedule → "only new" diff against persisted state → landing-page text snapshot → Slack/webhook alerts. The target customer is agencies who use it repeatedly. Business context is in README.md. This project is priority #2, after the ATS jobs-feed actor.

## Commands
- `npm run build`: tsc → `dist/` (uses `tsconfig.build.json`, src only)
- `npm run typecheck`: tsc over src + test
- `npm test`: vitest (`test/**/*.test.ts`). **Tests must not use the network.** Inject `fetchImpl` / `adapters` / `now`.
- `npm run start:mock`: local actor run with fixtures (`CAM_MOCK_MODE=1`). Storage goes to `./storage`.
- `npm run start:dev`: run src with tsx.
- Live mode needs `npx playwright install chromium` locally. It was deliberately not installed during scaffolding.

## Layout
```
.actor/            actor.json, input_schema.json, dataset_schema.json, Dockerfile
src/main.ts        Actor entry: read input → runMonitor → pushData + RUN_SUMMARY
src/pipeline.ts    runMonitor(input, deps): fetch → snapshot → diff → save state → notify (dependency-injected, testable)
src/input.ts       parseInput(): validation + defaults (platform applies schema defaults, local runs don't)
src/types.ts       Ad (normalized), LandingPageSnapshot, StoredAdState, MonitorState, AdChange, RunSummary
src/sources/       SourceAdapter interface (types.ts), google-transparency.ts, linkedin-ad-library.ts, index.ts registry
src/fixtures/      mock-ads.ts: deterministic fixtures (3 evergreen + 1 per-UTC-day ad per target)
src/diff.ts        creativeFingerprint(), diffAds(prev, current, succeededScopes, now)
src/snapshot.ts    extractLandingPageText() (pure), hashSnapshot(), fetchLandingPageSnapshot() (never throws)
src/state.ts       StateStore interface; ApifyKvStateStore (named KV store); MemoryStateStore (tests)
src/notify/        slack.ts (Block Kit payload), webhook.ts (versioned JSON), index.ts notifyAll()
src/hash.ts        sha256, normalizeText
test/              vitest unit tests + helpers.ts (makeAd)
```

## Key invariants (don't break)
- Ad id = `${source}:${sourceAdId}`, stable across runs. It is the diff key.
- `creativeFingerprint` excludes volatile fields (scrapedAt, lastShownAt, regions). If you change which fields it covers, every stored ad shows up as "changed" once. Treat that as a state migration.
- Adapters **throw** on failure. The pipeline then leaves that (source, target) scope out of removal detection and carries its state forward. Never return `[]` to mean "failed".
- State lives in a **named** KV store (`stateStoreName`) under `STATE-<stateKey>`, because the default store is per-run on the platform. `MonitorState.version` is 1. Bump it and add a migration if the shape changes.
- First run for a stateKey = baseline. No notifications unless `notifyOnFirstRun`.
- Notifications and snapshots never throw. Errors are recorded and logged.
- Webhook payload has `event` + `schemaVersion`. Treat it as a public contract.
- Slack messages are capped at 50 blocks (`SLACK_MAX_AD_BLOCKS` = 40 ad sections).

## Conventions
- ESM with NodeNext resolution: relative imports **must use the `.js` extension**.
- Strict TS with `noUncheckedIndexedAccess`. 4-space indent, single quotes.
- Keep business logic pure and dependency-injected. `main.ts` is the only place that touches `Actor` globals, apart from `ApifyKvStateStore`.
- Mark unfinished work with `TODO(live):` (needs live reverse-engineering) or `TODO:`.
- Keep `.actor/input_schema.json`, `parseInput` defaults (`DEFAULT_INPUT`), the README input table, and `.actor/dataset_schema.json` / `OutputRecord` in sync.

## Next steps (roughly in order)
1. Google live: intercept `SearchService/SearchCreatives` RPC responses in Playwright, paginate, map to `Ad`. Resolve advertiser names to `AR…` IDs.
2. LinkedIn live: search results → detail pages → `Ad`. Map domains to company names.
3. Apify Proxy config, retries/backoff, per-domain rate limiting for snapshots, and a Playwright fallback for JS-rendered landing pages.
4. Pay-per-event charging (`Actor.charge`), webhook HMAC signing, Slack retry, email digest.
5. Make sure the Playwright npm version matches the Docker base image's browser.
