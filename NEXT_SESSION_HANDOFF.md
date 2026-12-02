# EliteVIPTips Handoff

Updated: 2026-11-28

## 2026-11-29 bounded sports enrichment cache

- Branch `codex/sports-enrichment-cache-bound-20261129` adds a 250-entry LRU bound to the existing sports enrichment cache and caps the in-flight map. It preserves existing cache keys, TTL, provider order, and result mapping.
- Regression coverage fills the cache past capacity, touches the oldest entry, and confirms only the true least-recently-used key is fetched again.
- On this exact branch: targeted provider tests 7/7, full suite 279/279, lint and production build pass. No provider call to an external API or database write was made; tests use an injected in-memory stub.

## 2026-11-28 HT/FT public result filter

- PR #26 merged as `4787a8a`; Production deployment `dpl_Br3wPT36W2MypmuNqUitA2QN15SH` reached READY with nine functions.
- Branch `codex/htft-result-filter-20261128` adds clickable HT/FT transition counts and a separately paginated list of the corresponding completed matches on `/fudbal` and league pages. It reads the existing public snapshot only, preserves league result `offset` links, and exposes Match Finder in mobile football navigation. Filtered URLs are `noindex` and retain the base canonical URL.
- Focused public-football tests pass 7/7. The full suite passed 278/278 before the final SEO-only `noindex` addition; the focused test, lint and production build passed again after it. No database write, source activation, or Neon query was made.

## 2026-11-28 PWA offline shell

- PR #25 merged as `944c75a`; its production deployment `dpl_ABjrqF5bWZWuc25i3FaU4znbnQ6o` reached READY. The original 140-path dirty worktree remains untouched.
- Branch `codex/pwa-offline-shell-20261128` adds install icons, a scoped manifest, and a network-first navigation-only offline fallback. It does not cache API responses, private pages, JS bundles, or ticket data. The previous lazy-chunk recovery remains in place.
- On this exact branch: focused offline tests 2/2, full suite 277/277, lint and production build pass. The build includes `sw.js`, `offline.html`, and 192/512 PNG icons. No database write or Neon read was needed.

## 2026-11-28 isolated Firestore query cache

- Neon account status is being checked by the owner; browser access did not provide reliable account telemetry. Do not block independent work on it.
- The original `elite-analytics-production` worktree still has all 140 dirty paths. Its existing verified backup remains at `C:\Users\Nemanja\.codex\backups\elitevip-main-worktree-20261127-140path-refresh`; no path was reset or deleted.
- Branch `codex/firestore-query-cache-20261128` starts at `origin/main` after PR #24. It selectively carries the bounded LRU Firestore query-cache change and its focused test from the dirty worktree, without analytics/collector migrations.
- On this exact branch, focused cache tests pass 3/3, the full suite passes 275/275, and lint and production build pass. No Firestore write, Neon query, source activation, or production deploy was performed for this change.

## 2026-11-27 production analytics and Turso collector policy

- PR #20 (`e547787`) and PR #21 (`218f881`) are merged and Production deployments `dpl_4TNQvUXEdzzrMFPYZaJAifJpAdQo` and `dpl_EHZ4rSSa5WiLZwrQ59pX9owJKJaZ` reached READY. Authenticated production `/admin/historical-analytics` now shows the database-unavailable message and does not offer schema initialization on HTTP 503. This proves the old missing-schema label was misleading; it does **not** prove whether analytics tables exist. Production Neon SQL access remains blocked/unverified; no migration was run.
- Clean worktree `elite-analytics-recovery` is on `codex/turso-source-policy-20261127`, based on the merged PR #21. The original `elite-analytics-production` worktree and its 140 dirty paths remain untouched and SHA-256 backed up at `C:\Users\Nemanja\.codex\backups\elitevip-main-worktree-20261127-140path-refresh`.
- Public Turso ingest now consults the central `DATA_SOURCE_REGISTRY` for every incoming provider. It fails closed unless the server-side `PUBLIC_FOOTBALL_COLLECTOR_SOURCES` allowlist names that provider and its Registry record confirms unconditional public/commercial use. Unknown or conditional sources cannot write. The policy uses no Neon query; OIDC, `PUBLIC_FOOTBALL_SYNC_ENABLED`, Turso writer, freshness, and compare-and-swap gates remain. The allowlist is deliberately unset; no production sync is activated while OpenFootball is stale.
- PR #22 merged as `0a8c584`; Preview `dpl_4uTvTAwJJA9sNZ9RHvYuL2ikSEZR` and Production `dpl_Ht5K7cggWegeLjpG285zBp5WSzLH` reached READY. Both build outputs list nine lambda functions. Production has no `PUBLIC_FOOTBALL_COLLECTOR_SOURCES` variable, so collector ingest remains fail-closed. Smoke checks: `/`, `/history`, `/stats`, `/fudbal` returned HTTP 200; unauthenticated collector status returned HTTP 403. Protected Preview returned 302 to anonymous HTTP, so authenticated Preview E2E is not claimed.
- Local PR #22 checks: `npm test` 269/269; `npm run lint`, `npm run typecheck:api`, `npm run build` passed. `npm run vercel:functions:check` requires a local `.vercel/output/functions`; the actual Vercel Preview and Production outputs were inspected instead. No database writes were made.
- PR #23 merged as `e1629a8`; Preview `dpl_Efr12bXGvVcaJjBL6nHCDcsvoAYV` and Production `dpl_5DrqNrPoe8q5nDUHhdiwqXCpqGGw` reached READY with nine functions. Authenticated production admin Registry displayed `Collector allowlista nije podešena` for OpenFootball; SQL activation cannot change the collector allowlist, global write gate or freshness gate. Local checks: 270/270 tests, lint, API typecheck and build passed. No database write was made.
- During production admin verification an already-open SPA attempted to load the previous deployment's hashed `FootballAnalytics` chunk and temporarily showed the error boundary. One refresh loaded the current app and the Registry worked. A separate isolated fix adds one bounded automatic reload only for lazy-chunk failures, retaining the manual fallback on repeated failure.
- Phase 06 remains partial until a fresh licensed feed supports a verified sync. Phase 14 remains gated. No entire additional master phase can be claimed complete from these changes.

## 2026-11-27 analytics outage diagnosis

- PR #20 merged as `e547787` and its Production deployment `dpl_4TNQvUXEdzzrMFPYZaJAifJpAdQo` is READY. Authenticated `/admin/historical-analytics` now receives the existing 503 database-unavailable response, proving the earlier "schema uninitialized" message was a masked connectivity failure, not evidence of missing tables. The Production URL remains a non-exportable Vercel Secret; no schema inventory can be claimed while Neon is unavailable.
- PR #21 merged as `218f881` and Production deployment `dpl_EHZ4rSSa5WiLZwrQ59pX9owJKJaZ` is READY. Authenticated production verification confirmed the migration button absent during the outage; only HTTP 409 for a genuinely missing schema can offer initialization. No database write is part of this change. Local checks: 266/266 tests, lint, API typecheck, build pass.

- Isolated branch `codex/analytics-recovery-20261127` starts from merged PR #19 (`acf6525`); the original 140-path dirty worktree and verified backup remain untouched.
- Production has `ANALYTICS_DATABASE_URL` configured as a Vercel Secret. Preview and Development do not have that variable. Vercel CLI correctly refuses to export the Production secret, so no direct local SQL connection or schema inventory was attempted.
- Existing `analyticsSchemaReady` swallowed every SQL error and called an unavailable Neon connection an uninitialized schema. It now returns false only for an actual missing `fa_schema` table and propagates connection/quota errors to the existing 503 handler. The admin view clears a stale overview on failure, so it cannot offer migration during an outage.
- No database migration, import, production write, source activation, or Neon-heavy query has run. Local checks on this branch: 266/266 tests, lint, API typecheck and build pass. Production diagnosis remains pending Preview/Production verification; do not infer that tables are absent from the old message.

## 2026-11-27 isolated Registry continuation

- Original dirty worktree remains on `feature/elite-pro-football-database`. Its 112 status entries expanded to 140 paths; all 140 were copied and SHA-256 verified in `C:\Users\Nemanja\.codex\backups\elitevip-main-worktree-20261127-140path-refresh` (manifest SHA-256 `04F318C96D9CA7F3680EFB590AF9D9EEB3F9D917D71E3A464EDDA8C5150B0E0D`). No original path was reset or deleted.
- Registry integration is isolated in `codex/data-source-registry-20261127` from `origin/main` `f9283b3`. Reviewed hunks cover only the Registry model, admin display/API, provider activation preservation, importer/public-sync rights gates, and focused tests. Other local work remains outside this branch.
- Local isolated checks: `npm test` 264/264 after the additional public-sync rights-gate test; `npm run lint`, `npm run typecheck:api`, and `npm run build` pass. The existing separate Firestore emulator suite in the original worktree passes 9/9 with zero skips; it exercises baseline/proposal rules, not a Registry-specific Firestore schema (Registry adds none).
- No new Vercel API entrypoint was created. Preview deployment `dpl_C6jDf9ymkCa8NygYtFdDDaXdgtJJ` is READY and its inspected build output has exactly nine lambda functions. Local `vercel build` failed while Vercel CLI tried to create symlinks in its Windows cache (`EPERM`); the remote build succeeded. No production collector activation or database write was performed.
- Registry activation controls the SQL importer and legacy SQL public-sync plan. The current Turso collector remains a separate OpenFootball-only OIDC endpoint behind its own global write gate; it does not read Neon registry policy. Admin UI now states this boundary explicitly. A unified Turso policy needs a separately reviewed, non-Neon design before claiming complete source management.

### Original 20 phases: evidence checkpoint

Statuses refer to the named phase as a whole; a working subfeature does not mean the entire phase is finished. Production evidence below comes from the prior verified handoff unless a 2026-11-27 local test is named.

| Phase | Status | Evidence / remaining gap |
|---|---|---|
| 01 Audit | Completed locally | Existing audit and phase ledgers; no repeat audit in this continuation. |
| 02 Stability, backup, rollback | Partial | Verified 140-path backup and 9 emulator tests; full restore/rollback drill remains open. |
| 03 Infrastructure and costs | Partial | Turso public snapshot and cache are deployed per prior handoff; no current end-to-end cost measurement. |
| 04 Central football DB | Partial | `server/footballAnalytics/database.ts` and normalization exist; private analytics still depend on Neon. |
| 05 Python scraping | Blocked | No approved fresh multi-tier source or verified commercial rights; no scraper activated. |
| 06 Data Source Manager | Partial | Isolated Registry, API/admin gates and tests; Turso collector policy remains separate, and production verification is pending. |
| 07 Historical football DB | Partial / blocked | Historical importers and real archive exist; lower tiers and commercial import rights remain incomplete. |
| 08 Data quality | Partial | `normalization.ts`, conflict tests and source provenance exist; cross-source quality coverage is incomplete. |
| 09 Football statistics | Partial | HT/FT, form and H2H calculations have unit tests; production data freshness and full formula audit remain open. |
| 10 xG/xGA | Blocked | Existing optional fields do not establish a fresh, licensed, complete xG source. |
| 11 Club Intelligence | Not started | No verified sourced injury/lineup/news pipeline in current main. |
| 12 AI analysis | Partial | Manual Gemini analysis and tests exist; broader verified-context integration remains open. |
| 13 Football RAG | Not started | No approved document corpus or demonstrated need for retrieval. |
| 14 GitHub automation | Partial | Collector workflow is deployed with write gate off; first fresh licensed production sync has not succeeded. |
| 15 n8n | Not started | No demonstrated requirement beyond existing GitHub Actions. |
| 16 Match Finder | Partial | `/match-finder` public route exists; usable fresh coverage/filter depth is not verified. |
| 17 Public football stats | Partial | `/fudbal` Turso path and stale warning deployed; current results remain stale. |
| 18 SEO | Partial | SSR public routes, sitemap and robots exist; Search Console/indexing verification remains open. |
| 19 PWA | Not started | No safe public-only offline cache or install flow verified. |
| 20 Final QA/security | Partial | Local 263-test suite, lint/build/API typecheck and 9 emulator tests pass; Preview and production E2E remain open. |

## Current work

- Isolated collector branch: `codex/public-turso-collector-20261126`.
- PR #17 is the only PR in scope. PR #16 remains untouched.
- The main worktree backup is at `C:\Users\Nemanja\.codex\backups\elitevip-main-worktree-20261126-211451`; 137 copied files were SHA-256 verified against all 109 changed paths. Main worktree was not edited.
- PR #17's Turso-only compare-and-swap writer is retained; the local alternative was not copied because it reintroduced a separate PostgreSQL sync path.

## Collector safety changes deployed

- Require at least three distinct recent finished fixtures (maximum age: 10 days) and one distinct upcoming fixture before writing a snapshot. A stale available dataset is excluded rather than merged into the new snapshot.
- Refuse unresolved past fixtures and preserve existing finished scores on conflicts.
- Require a matching Turso read-back receipt before reporting a successful sync.
- Preserve the collector freshness/status metadata through the Turso payload parser so cron status checks can validate a stored write and skip redundant ingestion.
- Manual workflow dispatch is dry-run by default; a manual production write requires `confirm_write=true`. Scheduled runs are automatic after the one-time repository variable `ELITE_PUBLIC_FOOTBALL_DAILY_SYNC_ENABLED=true`; it remains unset/false because the first verified production sync has not succeeded.
- Dispatch policy is centralized and regression-tested: scheduled writes require the daily gate; manual writes require explicit confirmation; all other events remain read-only.

## Verified source state

- Live OpenFootball loader on 2026-11-26: Premier League and Championship returned schedules, but the latest finished result was 2026-09-20; League One, League Two, and National League current-season datasets were unavailable.
- The collector must not write this feed as current. A manually confirmed production workflow was attempted after deployment, but the freshness check failed before the ingest POST; no production database write occurred.
- Preview's existing snapshot also contained upcoming fixtures last checked on `2026-09-22`. Public API/page responses now mark source observations older than 10 days as stale, warn that upcoming times were not re-confirmed, and omit those stale fixtures from upcoming schedules.
- Repeated live read-only evaluation at `2026-11-26T20:40:36Z`: PL 380 and Championship 552 rows, both latest finished `2026-09-20`; League One/Two/National League 0 current rows. All five datasets were excluded by the 10-day gate; validation threw before any collector POST.
- Football-data.org's public documentation says the free tier is non-commercial; do not add it to the public snapshot without an explicit commercial licence. Other candidate feeds were also excluded where terms prohibit commercial use or reserve third-party rights.
- The same collector was run live again in forced local dry-run mode on 2026-11-26: 5 source datasets checked, 0 records eligible to transmit, 0 writes; latest actual finished OpenFootball result remained 2026-09-20.
- TheSportsDB's public API returned HTTP 200, but its England league search returned only five leagues (cups and three Isthmian divisions; no Premier League, Championship, League One/Two, or National League). Its free Isthmian Premier 2026/27 season endpoint returned 15 events with latest date 2026-08-11, so it does not meet current freshness/coverage needs even though the current terms permit monetized public display of API data.
- Football-Data.co.uk marked its files updated 2026-11-26, but its own fair-use policy restricts free data to personal/academic research and excludes commercial projects. It is not approved for this site's public dataset without a separate licensed product.
- `seanelvidge/England-football-results` advertises nightly top-four results through 2026-11-25, but its CC BY notice expressly covers the maintainer's original contributions only and reserves third-party source rights. Do not feed it to production without rights clearance.

## Validation and next actions

- `npm test`: 258/258 passed after the daily/manual dispatch policy change, including source-age labels, stale-upcoming suppression, and Turso freshness-metadata read-back.
- `npm run lint`, `npm run typecheck:api`, and `npm run build` passed. Build retains existing Vite native-config warnings about `__dirname` and a missing import extension.
- Final Preview `7048e02` reached READY; authenticated `/fudbal` showed the stale-source warning and the public API returned `rows: []` for the selected next-seven-day window. PR #17 was squash-merged as `f4bd5f98153a74572af8b6aadb2a0997d14388f8`; production deployment `dpl_EDbChoxvKKfJRXe5zoHfPLvFx7on` is READY and serves `eliteviptips.com`.
- Production smoke checks after deploy: `/`, `/history`, `/stats`, `/fudbal`, and the public overview API returned HTTP 200. The `/fudbal` warning is visible, API reports `dataStale: true`, `rows: 0`, and the same 3,636 total / 2,837 finished / 2,698 HT+FT records as before.
- Manual production workflow run [#1](https://github.com/nemanjazivkovic1605-spec/vip-tiketi-elite/actions/runs/45896762812) failed closed with “no fresh finished results in the last 10 days”; logs show failure before the ingest POST. The daily repository gate remains unset/false.
- Authenticated Git HTTPS push and GitHub REST work. The earlier GitHub MCP 404 was connector-specific; `gh` was not required.
- Latest local dry-run checked five datasets, found zero eligible records, and reported `writes: 0`. Do not enable the daily cron or attempt another production write until a source passes freshness, coverage and rights checks. No such source is currently available, so no incomplete snapshot may replace Turso.

## Production audit continuation (2026-11-29)

- Reproduced the live stale-data state: `/api/public-football` reports 2,837 finished results / 2,698 HT+FT, last source observation `2026-09-22`, stale status, and zero upcoming fixtures. Live `/h2h` still renders the inaccurate label “Poslednji zabeležen termin” for 30 directory entries.
- The current collector workflow had a job-level schedule condition which skipped scheduled runs entirely whenever `ELITE_PUBLIC_FOOTBALL_DAILY_SYNC_ENABLED` was not `true`. Removed only that skip condition: the daily workflow can now run its read-only diagnostic/dry-run, while the existing centralized write gate, OIDC, source-rights, freshness, and atomic Turso protections remain unchanged. No production write was enabled.
- H2H directory now counts `latestDate` only from finished scored matches on or before the Serbia-local current date. It separately exposes `nextDate` only for recently checked upcoming fixtures within 30 days, and the public directory labels both fields distinctly. Directory cache expires every five minutes so an event does not remain presented as upcoming after kickoff.
- Regression coverage added for future fixtures not being historical, next-fixture display, cache expiry after kickoff, and scheduled dry-run visibility. `npm test`: 281/281 passed; `npm run lint` (TypeScript): passed; `npm run build`: passed and prerendered seven existing public routes. Existing Vite config-loader warnings about `__dirname` and extensionless config import remain.
- These changes are isolated on branch `codex/production-audit-fixes-20261129` based on `origin/main` (`754277661251b8926e69f162a3eda3a4220e3c5d`); only the seven focused workflow/H2H/test files plus this handoff are intended for the PR. The separate main worktree remains untouched and dirty.
- Live production still serves the old H2H label and stale football snapshot until this branch is reviewed, previewed, and deployed. Fresh-data publishing remains blocked: the permitted OpenFootball inputs do not pass the collector's 10-day freshness gate; the last controlled run was dry-run only with zero writes. Do not replace the current snapshot or enable scheduled writes without a verified, rights-cleared, fresh source.

## 2026-11-29 FREE daily content and Safe Pick access

- Isolated implementation is on `codex/security-audit-fixes-20261129`; separate dirty worktree remains untouched. FREE daily content is public without login, daily FREE publication capacity is admin-configurable as 3/4/5 (default 3, no minimum forced), and active Safe Pick defaults to public FREE access with admin FREE/LOCKED control. Elite/VIP protection, ticket history, and ROI logic were not changed.
- Safe Pick guest data uses `publicSafePicks` with explicit field whitelisting; automation does not change the access mode. Existing `/settings/site` documents without `safePickAccess` resolve to FREE consistently in app and rules. Admin mode changes reconcile bounded active projections in a batch; settings refresh fails closed if the forced Firestore read fails.
- Validation on current code: `npm run lint` passed; `npm test` 303 passed / 0 failed / 1 skipped (emulator-only); `npm run build` passed and prerendered seven pages; `git diff --check` passed. No production Firestore writes or deployment were performed.
- Firestore emulator test in `tests/firestore-public-access-emulator.test.ts` passed against isolated demo project `demo-elite-tips-rules`: guest and ordinary user can read FREE projections, neither can read private VIP analysis, LOCKED denies guest/ordinary access to Safe Pick, and VIP/admin remain allowed. Existing settings document without `safePickAccess` correctly defaults to FREE. The test toolchain (Firebase CLI 13.35.1 and Temurin JRE 21.0.13.1) was installed only under local Temp; no project dependency/config changed. Do not expose emulator debug logs or test data as production data.

## 2026-12-02 six-slot FREE preparation and safety fixes

- Continued on `codex/daily-free-tips` at base `f4b6213c6a21795a3cadb294d654f04c674cef91`. Preserved all 38 pre-existing dirty paths (27 modified, 11 untracked); this handoff update is the 39th changed path. A verified current-state backup including all 39 paths is at `C:\Users\Nemanja\Documents\New project\elite-daily-free-tips-backup-20261202-complete`. No files were staged, committed, pushed, or deployed.
- Implemented a shared, tested six-slot assignment helper. Admin changes to an existing tip's access or date now reload the record and run the same complete save path as a full edit, recalculating its slot and synchronizing/removing public and approved projections. Switching to VIP clears both FREE projections; moving a FREE tip to another date gets the correct public/approved slot.
- Dry-run now separates recommendations from writable picks: it can show validated FREE candidates to the authenticated admin for review, but `gatedFreePicks` are excluded from `plannedWrites` until the exact server-only `DAILY_FREE_AUTO_PUBLISH_ENABLED === 'true'` gate is enabled. It emits an admin-only warning while closed; the default remains closed. The daily API preflight and dry-run both read `settings/site.dailyFreeLimit`, so slots 4–6 are not blocked by the old hard-coded/default three-slot precheck.
- Quality assessment now treats empty arrays and arrays containing only null/empty placeholders as missing data rather than as available league/form/xG/injury evidence.
- Validation after the changes: `npm run lint` passed; `npm run typecheck:api` passed; focused FREE/access/quality/security tests passed 40/40; full suite passed 332, failed 0, skipped 1 emulator-only test; `npm run build` passed and prerendered seven public pages; `git diff --check` passed. The isolated Firestore emulator test also passed 1/1 on the final rules using Firebase CLI 13.35.1 and the demo project. An unpinned `npx firebase-tools` attempt failed with `Invalid Version`, but pinned CLI works from npm cache; no project dependency or config was changed. Emulator authentication was not used.
- Vercel read-only inspection confirmed the current Production deployment is READY at base commit `f4b6213c6a21795a3cadb294d654f04c674cef91`. The production `DAILY_FREE_AUTO_PUBLISH_ENABLED` variable is absent (the gate therefore remains closed for code using the gate). Production has configured Gemini/API provider variable names, but values were never decrypted and no live call was made. The current shell has no provider credentials or authenticated Firebase CLI; a live admin dry-run and production rules/index deployment remain unverified. Do not enable publication or deploy until a real dry-run verifies fresh fixtures, actual odds, form samples, Gemini review, six-slot assignment and zero duplicate/manual overrides. No Firestore production writes were made.
