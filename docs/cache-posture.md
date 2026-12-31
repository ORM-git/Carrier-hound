# API Cache Posture & Header Behavior Catalog

**Status**: ACTIVE BASELINE  
**Scope**: All API routes under `src/app/api/**` and serverless functions under `netlify/functions/**`  
**Purpose**: Complete catalog of HTTP caching behavior across all CareerMonke backend endpoints, establishing a textual snapshot baseline to prevent undocumented routes or silent header drift across edge nodes, CDNs, and browsers.  
**RFC Standards**: RFC 9111 (HTTP Caching), RFC 9110 (HTTP Semantics)  
**Guard Scope**: `scripts/test-cache-posture.ts` is an **offline textual snapshot guard** (static file discovery plus source-text `Cache-Control` presence and snippet matching against this catalog). It does not execute runtime route handlers or simulate request branches unless representative branch fixtures are added.

---

## 1. Executive Summary

This catalog inventories every API route and serverless function in CareerMonke, detailing its authentication requirements, current `Cache-Control` header handling, target classification (split by caller state for dual-mode endpoints), and remediation posture.

### Summary Metrics
- **Total Files Audited**: 48 files (`33` Next.js API route files under `src/app/api/**` + `12` Netlify routable serverless functions + `3` internal Netlify helper modules).
- **Routable Endpoints**: 44 active endpoints.
- **Explicitly Sending `Cache-Control`**: 14 endpoints (`12` fully aligned + `2` with partial/unsafe directives noted below).
- **Sending `none set` (No Explicit `Cache-Control`)**: 29 endpoints (`7` `intentionally uncached` POST webhooks/telemetry/ingest/AI RPCs + `21` single-mode `private/no-store` routes + `1` dual-mode `/jobs/search` route). `src/app/api/jobs/search/route.ts` left this bucket on 17 Dec: its Bearer-authenticated answers now carry `private, no-store`; only `netlify/functions/jobs-search.ts` still sets none throughout.
- **At-Risk / Remediation Needed (25 endpoints total)**:
  - **21 Single-Mode Private / Authed / Sensitive Routes Missing `no-store`** (`none set`): All 8 admin routes (PII, analytics, audit activity, dead-letter replay), subscriber-only Pro feeds (`jobs/pro`, `netlify/functions/jobs-pro`), Bearer-authenticated candidate match routes (`jobs/top10`, `netlify/functions/jobs-top10`), user account actions (`account/delete`, `account/signout-all`), financial checkout/verification (`billing/razorpay/order`, `billing/razorpay/verify`), and HMAC email unsubscribe HTML/POST routes.
  - **2 Dual-Mode Search Routes (`src/app/api/jobs/search/route.ts`, `netlify/functions/jobs-search.ts`)**: Both read optional `Authorization: Bearer` tokens, check approval and Pro entitlement, read `user_preferences` (Next route also writes `eligibility_filter` on `?eligibility=on|off`), and return Pro-unmasked vs preview-masked rows. The Next route sets `Cache-Control: private, no-store` on every response to a request that presented a `Bearer` session (added 17 Dec, after measuring the live build answering a signed-in request with no directive at all), and also sets `no-store` on responses that open or serve a stable search session (flag `SEARCH_STABLE_PAGINATION_ENABLED`, default OFF). Its anonymous answer still sets no `Cache-Control`. `netlify/functions/jobs-search.ts` still sets none throughout. Neither sets `Vary: Authorization`; with `no-store` on the authenticated answers a validator is not needed there. Their **anonymous-safe preview** path is `public cacheable`, while their **authenticated/private** path is `private/no-store` and must **never** be shared-cached.
  - **1 Dual-Mode Stats Route Publicly Caching Authenticated Responses (`netlify/functions/stats.ts`)**: Anonymous `200` sets `"public, max-age=300, s-maxage=300, stale-while-revalidate=600"` (`public cacheable`), and errors return `"no-store"`, **but** the `isAuthenticated && isApproved` `200` branch reuses the same `headers` map and emits `public, max-age=300, s-maxage=300...` without `no-store` or `Vary: Authorization` (unlike `src/app/api/stats/route.ts`, which switches to `"no-store"` with `Vary: Authorization`).
  - **1 Streaming SSE Route Using `no-cache` Rather Than `no-store` (`src/app/api/ai/stream/route.ts`)**: Sends `"no-cache, no-transform"` on HTTP 200 SSE streams (`none set` on 404/JSON errors). Under RFC 9111, `no-cache` permits storage with revalidation—it is **not** equivalent to `private/no-store`.

---

## 2. RFC 9111 Directive Distinction: `no-store` vs `no-cache`

| Directive | RFC 9111 Semantics | Suitable Use Case | Safe for Authenticated / PII / Pro Payloads? |
| :--- | :--- | :--- | :--- |
| **`no-store`** (e.g. `private, no-store` / `private, no-cache, no-store, must-revalidate`) | Prohibits **all** caches (browser and shared CDN/proxy) from storing any part of the request or response. | Account actions, admin PII, billing, Pro feeds, health probes, personalized quotas/recommendations. | **Yes** — guarantees zero cached copies remain on disk or shared edges. |
| **`no-cache`** (e.g. `no-cache, no-transform` on SSE) | Allows caches to **store** the response, requiring origin revalidation before serving a cached copy; `no-transform` forbids proxy compression/buffering. | Server-Sent Events (`text/event-stream`) where proxy buffering breaks chunk delivery. | **No (on its own)** — `no-cache` is **not** `private/no-store` and should be paired with `private, no-store` when streaming user-specific AI completions. |

---

## 2b. Two Different Facts: The Header A Route Sends, And The Answer It Stores

`Cache-Control` says what a route asks the edge to do. It does not say whether the route keeps its own copy. On this deployment the difference is not academic: `/api/jobs/countries` sent `public, max-age=300` and still answered in 277-916ms on every call, `cf-cache-status: DYNAMIC` each time, because the CDN stored nothing and every request recomputed the country list. It was fixed by giving the route its own Workers Cache API entry, not by changing the header.

The catalog therefore records Cache API usage in its own field, `usesWorkerCacheApi`, and `scripts/test-cache-posture.ts` checks that field against each route's source in both directions: a route that starts using the Cache API cannot go unrecorded, and a recorded route cannot quietly stop using it.

| Route | How it stores its own answer |
| :--- | :--- |
| `src/app/api/jobs/countries/route.ts` | `caches.default` directly in the handler; stores the whole response for the same five minutes the header declares; the cold-cache static fallback is deliberately not stored. |
| `src/app/api/jobs/categories/route.ts` | `caches.default` directly in the handler. Per-colo by construction (the Workers cache does not replicate between data centres), keyed on the request URL, and the write is handed to `ctx.waitUntil` where a request context exists and awaited by the response where it does not - a write nobody waits on is cancelled when the response ends (22 Dec: one cold read in three never populated the cache from the same colo). The write is awaited and its outcome is reported on the response as `x-cm-cache-store` (`stored`, `hit`, or `refused:<status>:<reason>`) plus a `cachestore` Server-Timing mark, because `cache.put` resolves to undefined whether or not it stored (22 Dec). |
| `src/app/api/jobs/recommended/route.ts` | `edgePayloadCache` (`readEdgePayload` / `writeEdgePayload`) for the ranked pool, the degraded pool and per-user display answers. |
| `src/app/api/radar/route.ts` | `edgePayloadCache` (`readEdgePayload` / `writeEdgePayload`). |
| `src/app/api/stats/route.ts` | `publicEdgeCache` (`readPublicPayload` / `writePublicPayload`), including the last-known-good entry. |
| `src/app/api/ticker/route.ts` | `publicEdgeCache` (`readPublicPayload` / `writePublicPayload`). |

A Cache API entry and a header can disagree in the other direction too, which is why this is a separate field rather than folded into `hasCacheControl`: a stored entry is only as good as the key it is stored under, and a route that stores a personalised answer under a key built from the URL alone would hand it to the next caller.

---

## 3. Complete Catalog Table

> For dual-mode routes (`/api/jobs/search`, `/api/stats`, `netlify/functions/jobs-search.ts`, `netlify/functions/stats.ts`), caller posture is split explicitly into **Anonymous** vs **Authenticated (`Bearer`)**.

| Route / File Path | Methods | Auth Requirement | Current `Cache-Control` Header | Target Classification (Split if Dual-Mode) | Posture Assessment & Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `src/app/api/resume/profile/route.ts` | POST | User Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Service-role write of the caller's own confirmed profile, session re-read server-side, `private, no-store` on every response. |
| `src/app/api/account/delete/route.ts` | POST | User Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Authenticated account deletion lacks explicit `no-store`. |
| `src/app/api/account/export/route.ts` | POST | User Auth (`Bearer`) | `"no-store"` (via handler) | `private/no-store` | ✅ **Compliant**: Sends `no-store` with `attachment` disposition for personal data export. |
| `src/app/api/account/signout-all/route.ts` | POST | User Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Authenticated global session invalidation lacks explicit `no-store`. |
| `src/app/api/account/status/route.ts` | GET | User Auth (`Bearer`) | `"private, no-cache, no-store, must-revalidate"` | `private/no-store` | ✅ **Compliant**: Authenticated account status check enforces `private, no-cache, no-store, must-revalidate`. |
| `src/app/api/admin/me/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Per-admin verdict for the admin shell; no-store so no shared cache holds it. |
| `src/app/api/admin/mfa/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: The caller's own second-factor state and assurance level; per-admin, so no-store. |
| `src/app/api/admin/mfa/recover/route.ts` | POST | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Recovery-code redemption that deletes every factor on the account; no-store on both the success and the refusal. |
| `src/app/api/admin/ai-usage/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin AI usage counters and runtime limits send `private, no-store`. |
| `src/app/api/admin/audit-log/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin audit-log read (sensitive action history) sends `private, no-store`. |
| `src/app/api/admin/billing/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin billing overview (financial PII, audited) sends `private, no-store`. |
| `src/app/api/admin/early-access/approve/route.ts` | POST | Admin Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Administrative approval mutation lacks explicit `no-store`. |
| `src/app/api/admin/early-access/reject/route.ts` | POST | Admin Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Administrative rejection mutation lacks explicit `no-store`. |
| `src/app/api/admin/early-access/route.ts` | GET, POST | Admin Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: GET returns early access email PII to admins without `no-store`. |
| `src/app/api/admin/errors/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin error-log read (grouped error_events) sends `private, no-store`. |
| `src/app/api/admin/usage-abuse/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin usage and abuse read (aggregates only, no raw IPs or emails) sends `private, no-store`. |
| `src/app/api/admin/companies/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin company lookup sends `private, no-store`. |
| `src/app/api/admin/jobs/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin job lookup sends `private, no-store`. |
| `src/app/api/admin/secrets-check/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Names of the required secrets that are empty or absent; never a value. |
| `src/app/api/admin/flags/route.ts` | GET, PUT | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin feature-flag read and the platform-switch override (audit-first) send `private, no-store`. |
| `src/app/api/admin/replay/route.ts` | GET, POST | Admin Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Admin dead-letter inspection and replay lacks explicit `no-store`. |
| `src/app/api/admin/promo-codes/route.ts` | GET, POST, PATCH | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin promo-code list and changes send `no-store` on every response. |
| `src/app/api/admin/runtime-controls/route.ts` | GET, PUT | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin runtime-control read/mutation (audit-first) sends `private, no-store`. |
| `src/app/api/admin/sources/route.ts` | GET, PUT | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin source list and pause or resume mutation (audit-first) sends `private, no-store`. |
| `src/app/api/admin/scrapers/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin scraper source health read sends `private, no-store`. |
| `src/app/api/admin/stats/route.ts` | GET | Admin Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Internal admin analytics read without `private, no-store`. |
| `src/app/api/admin/users/activity/route.ts` | GET | Admin Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Security audit log and IP activity returned without `private, no-store`. |
| `src/app/api/admin/users/block/route.ts` | POST | Admin Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Admin user suspension mutation lacks explicit `no-store`. |
| `src/app/api/admin/users/detail/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Full single-user record (PII) sends `private, no-store`. |
| `src/app/api/admin/users/delete/route.ts` | POST | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin user deletion (destructive, audited) sends `private, no-store`. |
| `src/app/api/admin/users/export/route.ts` | GET | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Single-user privacy export (PII download, audited) sends `private, no-store`. |
| `src/app/api/admin/users/force-logout/route.ts` | POST | Admin Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Admin session revocation mutation (audited) sends `private, no-store`. |
| `src/app/api/admin/users/route.ts` | GET | Admin Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Returns user list with PII to admins without `private, no-store`. |
| `src/app/api/ai/route.ts` | POST | User Auth (`Bearer`) / Quota | `none set` | `intentionally uncached` | ℹ️ **POST RPC**: Dynamic AI generation POST (`no-store` recommended for defense in depth). |
| `src/app/api/ai/stream/route.ts` | POST | User Auth (`Bearer`) / Quota | `"no-cache, no-transform"` (200 SSE) / `none set` (errors) | Target: `private/no-store` (Current: `no-cache, no-transform`) | ⚠️ **Directive Distinction**: Sends `no-cache, no-transform` for SSE framing (prevents proxy buffering/transform), which is **not** `private/no-store`. Should add `private, no-store` on SSE and `no-store` on JSON errors. |
| `src/app/api/auth/security-event/route.ts` | POST | Public | `none set` | `intentionally uncached` | ✅ **Aligned**: Security telemetry ingest returning `204`. |
| `src/app/api/auth/accept-terms/route.ts` | POST | User Auth (`Bearer`) | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Records Terms acceptance in the caller's own user metadata, identified only by their bearer token; every response sends `private, no-store`. |
| `src/app/api/auth/signup/route.ts` | POST | Public | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Email+password signup with server-enforced Terms consent; every response sends `private, no-store`. |
| `src/app/api/auth/account-exists/route.ts` | POST | Public | `"private, no-store"` | `private/no-store` | ✅ **Compliant**: Answers whether an address already has an account; every response sends `private, no-store`, because a cached answer could tell one caller about another person's address. |
| `src/app/api/billing/orders/cancel/route.ts` | POST | User Auth (`Bearer`) | `"no-store"` | `private/no-store` | ✅ **Compliant**: Retires one of the caller's own unconfirmed orders (`created` -> `expired`) and never touches a paid order; every response, success or error, sends `no-store` because the answer is private to one reader and changes state. |
| `src/app/api/billing/razorpay/order/route.ts` | POST | User Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Financial order creation lacks explicit `no-store`. |
| `src/app/api/billing/promo/check/route.ts` | POST | User Auth (`Bearer`) | `"no-store"` | `private/no-store` | ✅ **Compliant**: Per-user promo code preview sends `no-store` on every response. |
| `src/app/api/billing/promo/redeem/route.ts` | POST | User Auth (`Bearer`) | `"no-store"` | `private/no-store` | ✅ **Compliant**: Redeems a 100% promo code into a Pro grant with no gateway call; sends `no-store` on every response, including the errors. |
| `src/app/api/billing/offer/route.ts` | GET, POST | User Auth (`Bearer`) | `"no-store"` | `private/no-store` | ✅ **Compliant**: Per-user pricing offer state sends `no-store` on every response. |
| `src/app/api/billing/plan-eligibility/route.ts` | GET | User Auth (`Bearer`) | `"no-store"` | `private/no-store` | ✅ **Compliant**: Per-user owned-plan state sends `no-store` on every response. |
| `src/app/api/billing/razorpay/receipt/route.ts` | GET | User Auth (`Bearer`) | `"no-store"` | `private/no-store` | ✅ **Compliant**: Read-only payment receipt for the caller's own paid order sends `no-store` on success and on every error response. |
| `src/app/api/billing/razorpay/subscription/route.ts` | POST | User Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Subscription creation lacks explicit `no-store`. |
| `src/app/api/billing/razorpay/verify/route.ts` | POST | User Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Payment verification mutation (`Bearer`-authed) lacks explicit `no-store`. |
| `src/app/api/billing/razorpay/webhook/route.ts` | POST | Razorpay Webhook Signature | `none set` | `intentionally uncached` | ✅ **Aligned**: Server-to-server webhook receiver. |
| `src/app/api/email/unsubscribe/route.ts` | GET, POST | Signed HMAC Token | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: GET renders HTML containing user's email; POST suppresses email; lacks `no-store`. |
| `src/app/api/health/ready/route.ts` | GET, HEAD | Public | `"no-store, no-cache, must-revalidate"` | `private/no-store` | ✅ **Compliant**: Readiness probe prohibits caching via `no-store`. |
| `src/app/api/health/route.ts` | GET, HEAD | Public | `"no-store, no-cache, must-revalidate"` | `private/no-store` | ✅ **Compliant**: Liveness probe prohibits caching via `no-store`. |
| `src/app/api/jobs/capabilities/route.ts` | GET | Public (booleans only) | `"no-store"` | `private/no-store` | ✅ **Compliant**: Edge route returning feature-flag booleans only; `no-store`, read per request. |
| `src/app/api/jobs/categories/route.ts` | GET | Public | `"public, max-age=300, s-maxage=600"` | `public cacheable` | ✅ **Compliant**: The category list as the data holds it (slug, label, live count), no per-reader input; one short shared cache window, and it is the same list every reader gets. |
| `src/app/api/jobs/countries/route.ts` | GET | Public | `"public, max-age=300"` | `public cacheable` | ✅ **Compliant**: The country list as the data holds it (code, name, live job count) from the cached radar aggregate, no per-reader input; five-minute shared cache, and the static fallback answers with the same window rather than an empty list. |
| `src/app/api/jobs/pro/route.ts` | GET, POST | Pro User (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Paid subscriber job feed returned without `private, no-store`. |
| `src/app/api/jobs/recommended/route.ts` | GET | Dual-Mode: Public (masked) / User Auth (`Bearer`: Pro & prefs) | `none set` | **Split**: Anon-safe = `public cacheable` / Authed = `private/no-store` | ⚠️ **Dual-Mode Unhedged**: Personalized recommendations inspect `Authorization: Bearer`, Pro status, and `user_preferences` with `none set`. Shared caching must not apply to authenticated/personalized calls; split anonymous-safe vs authenticated/private with `Vary: Authorization`. |
| `src/app/api/jobs/search/route.ts` | GET | Dual-Mode: Public (masked) / User Auth (`Bearer`: Pro & prefs) | `private, no-store` on every Bearer-session response (`no-store` on stable-session responses); `none set` on the anonymous answer | **Split**: Anon-safe = `public cacheable` / Authed = `private/no-store` | Reads `Authorization: Bearer`, Pro entitlement, and `user_preferences` (and updates `eligibility_filter` on `?eligibility=on|off`), returning Pro-unmasked vs masked data. The authenticated answer carries the directive it needed (17 Dec); the anonymous answer still sets none, and an unconditional `public, s-maxage` here remains forbidden. |
| `src/app/api/jobs/job-functions/route.ts` | GET | Public (service key server-side; flag `JOB_FUNCTION_PILL_FILTER_ENABLED`); `caches.default` keyed on the request URL, per colo, write handed to `ctx.waitUntil` or awaited by the response when there is no request context (22 Dec) | `"public, s-maxage=600, stale-while-revalidate=300"` (200) / no directive on the flag-off `404` and the `422` | `public cacheable` | ✅ **Compliant**: category/section/pill counts from the stored row `job_function_facet_snapshot`, the same list for every reader, ten-minute shared cache. No request runs `job_function_facet_counts`. Answers `404` while the flag is off, and the full taxonomy with no counts when the row is missing. |
| `src/app/api/jobs/job-functions/count/route.ts` | GET | Public (service key server-side; flag `JOB_FUNCTION_PILL_FILTER_ENABLED`) | `"public, s-maxage=120, stale-while-revalidate=60"` (200 with a number) / `"no-store"` on the degraded answers | `public cacheable` | ✅ **Compliant**: the single count the flyout's Confirm button shows, counted through `jobs_matching_job_function_count` - the relation the feed itself reads - so the number and the list cannot disagree. A count that cannot answer inside the RPC's 900ms budget answers `ok:false` with `no-store` rather than a partial figure. |
| `src/app/api/jobs/skill-suggestions/route.ts` | GET | Public | `"public, max-age=60"` (empty/degraded) / 3600s when non-empty / `"no-store"` (429) | `public cacheable` | ✅ **Compliant**: skill names only from the precomputed `skill_suggestions` table; degrades to an empty list. |
| `src/app/api/jobs/suggest/route.ts` | GET | Public | `"public, max-age=60"` (200) / `"no-store"` (err) | `public cacheable` | ✅ **Compliant**: Masked `jobs_public` title autocomplete cached 60s; errors/429 strictly `no-store`. |
| `src/app/api/jobs/suggested-searches/route.ts` | GET | Public | `"public, s-maxage=300, stale-while-revalidate=600"` (200) / `"no-store"` (err) | `public cacheable` | ✅ **Compliant**: Sidebar suggestions backed by one live sample read of active jobs (no exact counts, no fan-out); the sample is also cached per isolate (roles-independent) with single-flight; errors/429 strictly `no-store`. |
| `src/app/api/jobs/demo/route.ts` | GET | Public (signed demo session token) | `"no-store"` | `intentionally uncached` | ✅ **Compliant**: serves only the twelve job ids a signed fifteen-minute demo token names, unmasked, and only while `NEXT_PUBLIC_GUEST_DEMO_ENABLED` is exactly `"1"`; every answer is `no-store`, so a cached copy can never outlive the token that authorised it. |
| `src/app/api/demo/post-onboarding/route.ts` | POST | User Auth (Bearer) | `"no-store"` | `private/no-store` | ✅ **Compliant**: the only writer of the post-onboarding demo marker (auth user_metadata, merged not replaced, written once and never cleared), and the feed's one-open-card state is keyed to it; every answer is `no-store`, so a per-account marker can never be cached and served to another reader. |
| `src/app/api/jobs/demo/session/route.ts` | POST | Public (guest only; a signed-in reader gets `401`) | `"no-store"` | `intentionally uncached` | ✅ **Compliant**: mints the demo session - twelve ids for one category, signed, nothing stored - and every answer is `no-store`. |
| `src/app/api/jobs/top10/route.ts` | POST | User Auth (`Bearer`) + Approved / Pro | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Strictly requires `Authorization: Bearer <token>` (returns `401` to guests—no guest path) and computes personalized Pro job rankings; currently omits explicit `no-store`. |
| `src/app/api/me/quota/route.ts` | GET | User Auth (`Bearer`) | `"private, no-cache, no-store, must-revalidate"` | `private/no-store` | ✅ **Compliant**: Authenticated user quota enforces `private, no-cache, no-store, must-revalidate`. |
| `src/app/api/onboarding/route.ts` | POST | Authenticated User (`Bearer`) | `"private, no-cache, no-store, must-revalidate"` | `private/no-store` | ✅ **Compliant**: User onboarding preferences save enforces `private, no-cache, no-store, must-revalidate`. |
| `src/app/api/onboarding/linkedin/route.ts` | POST | Authenticated User (`Bearer`) | `"private, no-cache, no-store, must-revalidate"` | `private/no-store` | ✅ **Compliant**: LinkedIn URL save (user_metadata) enforces `private, no-cache, no-store, must-revalidate` on every response. |
| `src/app/api/onboarding/resume/route.ts` | POST | Authenticated User (`Bearer`) | `"private, no-cache, no-store, must-revalidate"` | `private/no-store` | ✅ **Compliant**: Private resume upload (store + server-side parse into the owner-only profile) enforces `private, no-cache, no-store, must-revalidate` on every response. |
| `src/app/api/radar/route.ts` | GET | Public | `'public, s-maxage=300, stale-while-revalidate=600'` | `public cacheable` | ✅ **Compliant**: Uniform public job radar edge-cached 5m with 10m SWR and weak ETag. |
| `src/app/api/radar/jobs/route.ts` | GET | Public (Bearer optional; rows masked for a non-paying reader) | None set | private/no-store | Not cached: body depends on the Authorization header |
| `src/app/api/stats/route.ts` | GET | Dual-Mode: Public (anon) / Approved User Auth (`Bearer`) | `"public, s-maxage=60, stale-while-revalidate=300"` (no `Auth`) / `"no-store"` (`Auth` or err) + `Vary: Authorization` | **Split**: Anon-safe = `public cacheable` / Authed = `private/no-store` | ✅ **Compliant**: Any request with `Authorization` header (valid or invalid) receives `"no-store"` + `Vary: Authorization`; only anonymous calls receive edge `s-maxage`. |
| `src/app/api/ticker/route.ts` | GET | Public | `"public, s-maxage=60, stale-while-revalidate=300"` (200) / `"no-store"` (err) | `public cacheable` | ✅ **Compliant**: Public recent job feed edge-cached 60s with SWR and weak ETag; errors `no-store`. |
| `src/app/api/analytics/internal-user/route.ts` | GET | User Auth (`Bearer`; anonymous callers get `false`) | `"no-store"` | `private/no-store` | ✅ **Compliant**: Answers only whether the caller's own session is one of ours, for the PostHog internal-traffic marker; no address is returned and every response is `no-store`. |
| `src/app/api/events/route.ts` | POST | User Auth (`Bearer`; anonymous requests are dropped) | `none set` | `intentionally uncached` | ✅ **Aligned**: Consent-gated per-user event ingest POST. |
| `src/app/api/track/route.ts` | POST | Public / Optional `Bearer` | `none set` | `intentionally uncached` | ✅ **Aligned**: Analytics funnel ingest POST. |
| `src/app/api/version/route.ts` | GET, HEAD | Public | `"no-store, no-cache, must-revalidate"` | `private/no-store` | ✅ **Compliant**: Build identity (commit sha and build time) must never be cached - a cached answer would report a stale build. |
| `netlify/functions/account-delete.ts` | POST | User Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Authed account deletion serverless endpoint lacks explicit `no-store`. |
| `netlify/functions/ai.ts` | POST | User Auth (`Bearer`) / Quota | `none set` | `intentionally uncached` | ℹ️ **POST RPC**: Serverless AI completion POST (`no-store` recommended for defense in depth). |
| `netlify/functions/billing-razorpay-order.ts` | POST | User Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Financial order creation serverless endpoint lacks explicit `no-store`. |
| `netlify/functions/billing-razorpay-receipt.ts` | GET | User Auth (`Bearer`) | `"no-store"` | `private/no-store` | ✅ **Compliant**: Netlify mirror of the read-only payment receipt route; sends `no-store` on success and on every error response. |
| `netlify/functions/billing-razorpay-subscription.ts` | POST | User Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Subscription creation serverless endpoint lacks explicit `no-store`. |
| `netlify/functions/billing-razorpay-verify.ts` | POST | User Auth (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Payment verification serverless endpoint (`Bearer`-authed) lacks explicit `no-store`. |
| `src/app/api/billing/razorpay/webhook/route.ts` | POST | Razorpay Webhook Signature | `none set` | `intentionally uncached` | ✅ **Aligned**: Server-to-server webhook receiver. |
| `netlify/functions/email-unsubscribe.ts` | GET, POST | Signed HMAC Token | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Confirmation HTML and email suppression endpoint lacks explicit `no-store`. |
| `netlify/functions/health.ts` | GET | Public | `"no-store, no-cache, must-revalidate"` | `private/no-store` | ✅ **Compliant**: Serverless health check prohibits caching via `no-store`. |
| `netlify/functions/jobs-pro.ts` | GET, POST | Pro User (`Bearer`) | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Serverless Pro subscriber feed lacks explicit `no-store`. |
| `netlify/functions/jobs-search.ts` | GET | Dual-Mode: Public (masked) / User Auth (`Bearer`: Pro & prefs) | `none set` | **Split**: Anon-safe = `public cacheable` / Authed = `private/no-store` | ⚠️ **Dual-Mode Unhedged**: Mirrors `/api/jobs/search`: inspects `Bearer`, Pro status, and `user_preferences` with `none set`. Shared caching **must not** apply to authenticated/Pro responses; split anonymous-safe vs authenticated/private headers with `Vary: Authorization`. |
| `netlify/functions/jobs-top10.ts` | POST | User Auth (`Bearer`) + Approved / Pro | `none set` | `private/no-store` | ⚠️ **Needs Remediation**: Strictly requires `Authorization: Bearer <token>` (returns `401` to guests—no guest path) and returns personalized Pro job matches without explicit `no-store`. |
| `netlify/functions/stats.ts` | GET | Dual-Mode: Public (anon) / Approved User Auth (`Bearer`) | `"public, max-age=300, s-maxage=300, stale-while-revalidate=600"` (all 200, **even auth!**) / `"no-store"` (403/5xx) | **Split**: Anon-safe = `public cacheable` / Authed = `private/no-store` | ⚠️ **Auth Branch Publicly Cached**: Anonymous 200 is safely `public cacheable`, **but** authenticated approved `200` responses inherit the same `public, max-age=300, s-maxage=300` header with no `Vary: Authorization` or `no-store` override. |
| `netlify/functions/ticker.ts` | GET | Public | `"public, max-age=60, s-maxage=60, stale-while-revalidate=120"` (200) / `"no-store"` (err) | `public cacheable` | ✅ **Compliant**: Edge-cached public ticker with 60s TTL / 120s SWR; errors `no-store`. |
| `netlify/functions/_cors.ts` | N/A | N/A (Helper) | `none set` | `intentionally uncached` | ℹ️ **Internal Helper**: CORS header builder module (not a routable endpoint). |
| `netlify/functions/_logger.ts` | N/A | N/A (Helper) | `none set` | `intentionally uncached` | ℹ️ **Internal Helper**: Safe logger module (not a routable endpoint). |
| `netlify/functions/_sharedRateLimit.ts` | N/A | N/A (Helper) | `none set` | `intentionally uncached` | ℹ️ **Internal Helper**: Shared rate limit utility (not a routable endpoint). |

---

## 4. Classification Breakdown

### 4.1 Anonymous-Safe `public cacheable` Endpoints
Routes whose response is identical for all anonymous callers and exposes zero PII, user preferences, or Pro-unmasked attributes:
- `src/app/api/radar/route.ts`: `'public, s-maxage=300, stale-while-revalidate=600'`
- `src/app/api/ticker/route.ts`: `"public, s-maxage=60, stale-while-revalidate=300"` (`"no-store"` on errors)
- `src/app/api/jobs/suggest/route.ts`: `"public, max-age=60"` (`"no-store"` on 400/429/5xx)
- `src/app/api/jobs/suggested-searches/route.ts`: `"public, s-maxage=300, stale-while-revalidate=600"` (`"no-store"` on 429/5xx)
- `netlify/functions/ticker.ts`: `"public, max-age=60, s-maxage=60, stale-while-revalidate=120"` (`"no-store"` on errors)
- **Dual-Mode Anonymous Branches Only**:
  - `src/app/api/stats/route.ts` (**no `Authorization` header only**): `"public, s-maxage=60, stale-while-revalidate=300"`, `Vary: Authorization` (authenticated or any `Authorization` header switches to `"no-store"`).
  - `netlify/functions/stats.ts` (**anonymous callers only**): `"public, max-age=300, s-maxage=300, stale-while-revalidate=600"` (⚠️ authenticated branch must be fixed to send `"no-store"` + `Vary: Authorization`).
  - `src/app/api/jobs/search/route.ts` and `netlify/functions/jobs-search.ts` (**anonymous-safe preview branch only**, no `Authorization` header): target `public cacheable` (currently `none set`).

### 4.2 Private / No-Store Endpoints & Branches
Endpoints handling authenticated sessions (`Bearer`), PII, admin operations, billing, Pro-unmasked data, user preferences, HMAC tokens, or health checks:
- **Compliant (`no-store` already set)**:
  - `src/app/api/health/route.ts`, `src/app/api/health/ready/route.ts`, `netlify/functions/health.ts` (`"no-store, no-cache, must-revalidate"`)
  - `src/app/api/me/quota/route.ts`, `src/app/api/onboarding/route.ts`, `src/app/api/onboarding/linkedin/route.ts`, `src/app/api/onboarding/resume/route.ts`, `src/app/api/account/status/route.ts` (`"private, no-cache, no-store, must-revalidate"`)
  - `src/app/api/account/export/route.ts`, `src/app/api/billing/razorpay/receipt/route.ts`, `src/app/api/billing/offer/route.ts`, `src/app/api/billing/plan-eligibility/route.ts`, `netlify/functions/billing-razorpay-receipt.ts` (`"no-store"`)
  - `src/app/api/jobs/capabilities/route.ts` (`"no-store"`)
  - `src/app/api/stats/route.ts` (**authenticated / any `Authorization` header branch**: `"no-store"` + `Vary: Authorization`)
- **Non-`no-store` / Missing `no-store` Remediation Targets**:
  - **Dual-Mode Authenticated Branches (Never Shared-Cache)**: `src/app/api/jobs/search/route.ts` (authenticated `Bearer` / Pro / `user_preferences` / `?eligibility=on|off`), `netlify/functions/jobs-search.ts` (authenticated `Bearer` / Pro / `user_preferences`), and `netlify/functions/stats.ts` (authenticated approved `200` branch currently inherits `public, max-age=300...`).
  - **21 Single-Mode Private/Authed Routes (`none set`)**: All 8 `admin/**` routes, `jobs/pro` & `netlify/functions/jobs-pro`, `jobs/top10` & `netlify/functions/jobs-top10` (`Bearer`-required, no guest mode), `account/delete` & `netlify/functions/account-delete`, `account/signout-all`, `billing/razorpay/order` & `verify` (Next + Netlify), and `email/unsubscribe` (Next + Netlify).
  - **SSE Stream Lacking `no-store`**: `src/app/api/ai/stream/route.ts` currently emits `"no-cache, no-transform"` (`no-cache` != `no-store`).

### 4.3 Intentionally Uncached
Dynamic write operations, webhook receivers, telemetry ingest, and AI RPC endpoints (with `"no-store"` recommended for defense in depth on authed AI RPCs):
- `src/app/api/auth/security-event/route.ts`, `src/app/api/track/route.ts`
- `src/app/api/billing/razorpay/webhook/route.ts`
- `src/app/api/ai/route.ts`, `netlify/functions/ai.ts`
- Internal utility modules: `netlify/functions/_cors.ts`, `_logger.ts`, `_sharedRateLimit.ts`

---

## 5. Remediation Plan & Recommendations

1. **Phase 1 (This PR — Guard & Accurate Catalog Only)**: Lock this baseline via `docs/cache-posture.md` and the offline textual snapshot guard `scripts/test-cache-posture.ts` with zero runtime modifications.
2. **Phase 2 (Future Runtime Hardening)**:
   - **Never add an unconditional `public, s-maxage` header to `/api/jobs/search` or `netlify/functions/jobs-search.ts`.** Follow the exact dual-mode pattern in `src/app/api/stats/route.ts`:
     - Whenever `Authorization` is present (valid or invalid), user preferences are read/mutated (`?eligibility=on|off`), or Pro data is served: return `Cache-Control: no-store` (or `private, no-store, must-revalidate`) and `Vary: Authorization`.
     - Only allow shared caching (`public, s-maxage=60, stale-while-revalidate=120` + `Vary: Authorization`) when no `Authorization` header is present and no user-specific mutation occurred.
   - **Fix `netlify/functions/stats.ts` authenticated `200` branch** to override `headers["Cache-Control"] = "no-store"` and add `Vary: Authorization` whenever `Authorization` is present, matching `src/app/api/stats/route.ts`.
   - **Update `src/app/api/ai/stream/route.ts`** from `"no-cache, no-transform"` to `"private, no-store, no-cache, no-transform"` on HTTP 200 SSE frames (preserving `no-transform` for streaming while preventing storage) and `"no-store"` on non-200 JSON responses.
   - **Add explicit `private, no-store`** across all `/api/admin/**`, `jobs/pro`, `jobs/top10`, `account/**`, `billing/razorpay/**`, and `email/unsubscribe` routes.
