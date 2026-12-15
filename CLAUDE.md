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
.actor/            actor.json, input_schema.json, dataset_schema.json, pay_per_event.json (ASSUMED prices), Dockerfile
src/main.ts        Actor entry: input → proxy config → http client/renderer → runMonitor → pushData + RUN_SUMMARY; Actor.charge hook (platform only)
src/pipeline.ts    runMonitor(input, deps): fetch → snapshot → diff → save state → notify → charge (dependency-injected, testable)
src/input.ts       parseInput(): validation + defaults (platform applies schema defaults, local runs don't)
src/types.ts       Ad (normalized), LandingPageSnapshot, StoredAdState, MonitorState, AdChange, RunSummary
src/http.ts        impit (Chrome TLS) fetch, fetchWithRetry (backoff, Retry-After), HostThrottle, createHttpClient, block detection
src/targets.ts     parseTarget (`Name|domain|AR…`, `keyword:`, `domain:`), deriveCompanyName, advertiserMatchesQuery
src/render.ts      Playwright renderer (lazy) for JS-rendered landing pages
src/sources/       types.ts (SourceAdapter, FetchAdsResult), google-transparency.ts + google-parse.ts (RPC wire format),
                   linkedin-ad-library.ts + linkedin-parse.ts (HTML parsing), geo.ts (region ↔ Google criterion), index.ts
src/fixtures/      mock-ads.ts: deterministic fixtures (3 evergreen + 1 per-UTC-day ad per target)
src/diff.ts        creativeFingerprint(), diffAds(prev, current, succeededScopes, now)
src/snapshot.ts    extractLandingPageText() (pure), hashSnapshot(), fetchLandingPageSnapshot() (never throws; optional renderPage fallback)
src/state.ts       StateStore interface; ApifyKvStateStore (named KV store); MemoryStateStore (tests)
src/notify/        slack.ts, webhook.ts, types.ts (postJson with retry/backoff), index.ts notifyAll()
test/              vitest unit tests + helpers.ts + fixtures/{google,linkedin} (REAL saved responses; refresh when the sites change)
```

## Key invariants (don't break)
- Ad id = `${source}:${sourceAdId}`, stable across runs. It is the diff key.
- `creativeFingerprint` excludes volatile fields (scrapedAt, lastShownAt, regions, previewUrl). If you change which fields it covers, every stored ad shows up as "changed" once. Treat that as a state migration.
- Ads with `detailsIncomplete` keep their previous fingerprint in the diff (enrichment failures must not look like edits).
- Adapters **throw** on failure. The pipeline then leaves that (source, target) scope out of removal detection and carries its state forward. Never return `[]` to mean "failed". An adapter returning `{complete: false}` (capped by maxAds) is also excluded from removal detection.
- State lives in a **named** KV store (`stateStoreName`) under `STATE-<stateKey>`, because the default store is per-run on the platform. `MonitorState.version` is 1. Bump it and add a migration if the shape changes.
- First run for a stateKey = baseline. No notifications unless `notifyOnFirstRun`.
- Notifications and snapshots never throw (notifications retry 429/5xx with backoff). Errors are recorded and logged.
- Webhook payload has `event` + `schemaVersion`. Treat it as a public contract.
- Slack messages are capped at 50 blocks (`SLACK_MAX_AD_BLOCKS` = 40 ad sections).
- Charge events (`target-monitored`, `new-ad`, `landing-page-snapshot`) must match `.actor/pay_per_event.json`; charging only happens on the platform. Prices there are assumptions.
- `impit` ships platform binaries as optional deps: the Dockerfile must NOT use `--omit=optional`.

## Conventions
- ESM with NodeNext resolution: relative imports **must use the `.js` extension**.
- Strict TS with `noUncheckedIndexedAccess`. 4-space indent, single quotes.
- Keep business logic pure and dependency-injected. `main.ts` is the only place that touches `Actor` globals, apart from `ApifyKvStateStore`.
- Mark unfinished work with `TODO(live):` (needs live reverse-engineering) or `TODO:`.
- Keep `.actor/input_schema.json`, `parseInput` defaults (`DEFAULT_INPUT`), the README input table, and `.actor/dataset_schema.json` / `OutputRecord` in sync.
- Live checks: `npm run build`, write `storage/key_value_stores/default/INPUT.json`, `node dist/main.js`, inspect `storage/datasets/default`, run twice (2nd run must report 0 new). Both sites are undocumented; when parsers break, save a fresh response into `test/fixtures` and fix against it.

## Next steps (roughly in order)
1. Validate on the Apify platform: residential proxy behaviour at agency scale, Actor.charge + pay_per_event.json, Docker build (impit optional deps, Chromium version vs. Playwright 1.66).
2. Snapshot caching: re-snapshot known ads only every N days; per-domain politeness for landing pages.
3. Webhook HMAC signing, email digest.
4. Google: landing URLs for text ads are only inferred from the display URL; look for a better source.
