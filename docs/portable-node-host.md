# Portable Node transport for EliteVIPTips

This isolated port preserves the pinned Vite/React build and the existing native Node API and public football rendering. It is not a production cutover, a database migration, or a copy of production data. Original Vercel and GitHub workflows are unchanged. Node 24 is used because the pinned prerender emits for Node 24 and Vite 8 pins its supported Node range.

## Local transport check

From the root of the checkout:

```sh
npm ci --include=dev --no-audit --no-fund
npm run build
npm run lint
npm run typecheck:api
npm test
node --import tsx server/portable/start.ts
```

Open `http://127.0.0.1:3000`. Do not supply real credentials. This preview binds to a loopback address, sets noindex, and restricts browser connections to the local origin. Registration/login/checkout require an **independent** test Firebase project/emulator and a client build with explicit test configuration; the current frontend can otherwise fall back to the tracked production Firebase app. Do not put this local preview behind a public proxy. It does not certify that a football fallback is current. For deterministic router tests, use `npm run build && node --import tsx --test tests/portable-host.test.ts`; the tests use temporary HTML fixtures and guard-only calls to the real handlers.

## Production host contract, only after verified backup and isolated integration

- Build through `npm run build`; use Node 24, this checkout as working directory, and `node --import tsx server/portable/start.ts`. Carry `dist/`, the generated `server/publicFootball/view.js`, application source/dependencies, and the tracked football data directories. Retain installed development dependencies because the start command uses the TS loader.
- For a vetted container host, set `EVT_NODE_MODE=production`, its assigned `PORT`, and explicitly set `HOST=0.0.0.0` behind the authenticated hosting edge. Put secrets in the provider's secret store, not frontend Vite variables, and ensure production and isolated test projects use distinct credentials. Adapter sets the legacy `VERCEL_ENV` application profile strictly for the chosen mode; it does **not** set the trusted-Vercel runtime flag.
- Check a real test account, password/verification and Google sign-in flows, server token/authorization guards, ticket access, public read projections, sitemap, redirects, fresh provider results, and production quota headroom before any DNS change. Validate tests with fixtures, not live writes. Preserve existing database locations and existing metadata/history.
- Original requests to the canonical domain keep routing to existing APIs and their native authorization rules. No automatic cron jobs are started. Select one scheduler/writer per operation before enabling any schedule. Keep the original GitHub Actions OIDC audience/workflow/ref checks intact; separate staging must not use production OIDC writers.
- Existing application behavior uses the TCP peer when a trusted platform header is not available. On a shared proxy, that may place guests in a single rate-limit bucket. The origin rejects untrusted forwarding headers; validate legitimate shared-proxy guest traffic and define trusted-edge identity before certifying guest purchase parity.
- This transport preserves existing SSR and cache headers, but does not implement a shared cache. A dynamic VPS/Node provider must be vetted for CPU, memory, traffic, sleep, commercial use and 0 EUR without any card/automatic paid plan. CDN ahead of the app must never cache authenticated or private responses. Once the asset-only and production checks are green, reduce duplicated jobs or SSR costs in a separate review.
- Keep the existing Vercel/DNS sources of truth intact until verification. Switching back to a paused Vercel is a configuration rollback only, not a recovery. Reverting the adapter requires no database overwrite; use the last verified healthy host or separate honest maintenance fallback.

## Publicly reachable hosting plumbing preview (not live application)

Use `npm ci --include=dev --no-audit --no-fund && npm run build` as the build command and `node server/portable/hosted-preview.mjs` as the start command. Node takes the provider's `PORT` (default 10000) and binds `0.0.0.0`; set the health path to `/_hosting-preview-health`. Configure **no** Firebase or analytics secrets and no scheduled jobs. This independent entrypoint serves only six allowlisted prerendered pages, built CSS and a few public images. It does not import the application's API/SSR, load any data, or expose the JS bundles, snapshots, history/statistics, forms, login, or other functionality. Its visible preview banner, mandatory noindex, no-store and restrictive CSP also protect against inadvertently using a preview as production.
