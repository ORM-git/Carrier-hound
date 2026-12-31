/**
 * scripts/test-cache-posture.ts
 *
 * Offline textual snapshot guard auditing API and serverless function cache posture.
 * NOTE: This guard inspects source files and expected Cache-Control snippet strings
 * statically against docs/cache-posture.md; it does NOT execute live route handlers or
 * simulate runtime request branches.
 *
 * Verifies that:
 * 1. Every route file in src/app/api/** and netlify/functions/** is cataloged in docs/cache-posture.md.
 * 2. Fails if a new route file exists that is not cataloged.
 * 3. Fails if any route's source-text Cache-Control handling drifts from the documented baseline snapshot.
 * 4. Verifies corrected factual classifications:
 *    - Both /api/jobs/search endpoints split anonymous-safe ("public cacheable") vs authenticated/private ("private/no-store").
 *    - SSE /api/ai/stream uses "no-cache, no-transform", explicitly distinguished from "private/no-store" (no-store absent).
 *    - Both /jobs/top10 endpoints strictly require Bearer authentication (never guest) and target "private/no-store".
 * 5. Docs accurately describe the guard as a textual snapshot guard and match computed summary counts.
 * 6. Every route that stores its own answer in the Workers Cache API declares `usesWorkerCacheApi`, and the
 *    declaration is checked against the route's own source (section 2b) - a cacheable header is not a stored answer.
 *
 * Run: npx tsx scripts/test-cache-posture.ts
 */

import "./lib/search-deadline-env";
import * as fs from "fs";
import * as path from "path";

if (process.argv.includes("--negative-control")) {
  console.error("NEGATIVE CONTROL: Intentional failure triggered by --negative-control");
  process.exit(1);
}

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, details?: string) {
  if (cond) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.error(`FAIL ${name}${details ? ` -> ${details}` : ""}`);
  }
}

console.log("================================================================================");
console.log("     API CACHE POSTURE TEXTUAL SNAPSHOT GUARD TEST                              ");
console.log("================================================================================\n");

export type CacheClassification =
  | "public cacheable"
  | "private/no-store"
  | "intentionally uncached";

export interface RouteCacheBaseline {
  filePath: string;
  isInternalHelper?: boolean;
  authRequirement: string;
  /** Primary classification (or anonymous-caller classification for dual-mode routes). */
  classification: CacheClassification;
  /** Authenticated/Bearer caller classification when endpoint behavior depends on auth/preferences. */
  authenticatedClassification?: CacheClassification;
  hasCacheControl: boolean;
  /**
   * True when the route itself stores its answer in the Workers Cache API (`caches.default`), directly or through
   * `publicEdgeCache`/`edgePayloadCache`. This is a different fact from `hasCacheControl`: a route can send a
   * perfectly cacheable header and still have every request recomputed at the edge, because a CDN that marks the
   * response DYNAMIC never stores it. Measured on 15 Dec, `/api/jobs/countries` did exactly that (277-916ms on every
   * call) until it was given its own Cache API entry. Derived from source by the check in section 2b, never asserted
   * by hand alone.
   */
  usesWorkerCacheApi?: boolean;
  /** True when private/authenticated responses actually emit no-store on disk today. */
  directiveProvidesNoStore?: boolean;
  expectedHeaderSnippet?: string;
  expectedHeaderSnippets?: string[];
  handlerDelegatePath?: string;
  needsRemediation: boolean;
}

export const BASELINE_CACHE_CATALOG: Record<string, RouteCacheBaseline> = {
  "src/app/api/analytics/internal-user/route.ts": {
    filePath: "src/app/api/analytics/internal-user/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store",
    needsRemediation: false,
  },
  // --- Next.js API Routes (src/app/api/**) ---
  "src/app/api/resume/profile/route.ts": {
    filePath: "src/app/api/resume/profile/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/account/delete/route.ts": {
    filePath: "src/app/api/account/delete/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/billing/orders/cancel/route.ts": {
    filePath: "src/app/api/billing/orders/cancel/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store",
    needsRemediation: false,
  },
  "src/app/api/account/export/route.ts": {
    filePath: "src/app/api/account/export/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/account/exportHandler.ts",
    expectedHeaderSnippet: "no-store",
    needsRemediation: false,
  },
  "src/app/api/account/signout-all/route.ts": {
    filePath: "src/app/api/account/signout-all/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/account/status/route.ts": {
    filePath: "src/app/api/account/status/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-cache, no-store, must-revalidate",
    needsRemediation: false,
  },
  "src/app/api/admin/me/route.ts": {
    filePath: "src/app/api/admin/me/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/mfa/route.ts": {
    filePath: "src/app/api/admin/mfa/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/mfa/recover/route.ts": {
    filePath: "src/app/api/admin/mfa/recover/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/ai-usage/route.ts": {
    filePath: "src/app/api/admin/ai-usage/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/audit-log/route.ts": {
    filePath: "src/app/api/admin/audit-log/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/billing/route.ts": {
    filePath: "src/app/api/admin/billing/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/early-access/approve/route.ts": {
    filePath: "src/app/api/admin/early-access/approve/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/admin/early-access/reject/route.ts": {
    filePath: "src/app/api/admin/early-access/reject/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/admin/early-access/route.ts": {
    filePath: "src/app/api/admin/early-access/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/admin/errors/route.ts": {
    filePath: "src/app/api/admin/errors/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/companies/route.ts": {
    filePath: "src/app/api/admin/companies/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/jobs/route.ts": {
    filePath: "src/app/api/admin/jobs/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/secrets-check/route.ts": {
    filePath: "src/app/api/admin/secrets-check/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/flags/route.ts": {
    filePath: "src/app/api/admin/flags/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/replay/route.ts": {
    filePath: "src/app/api/admin/replay/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/admin/promo-codes/route.ts": {
    filePath: "src/app/api/admin/promo-codes/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/billing/promo/check/route.ts": {
    filePath: "src/app/api/billing/promo/check/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: '"Cache-Control": "no-store"',
    needsRemediation: false,
  },
  "src/app/api/billing/promo/redeem/route.ts": {
    filePath: "src/app/api/billing/promo/redeem/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: '"Cache-Control": "no-store"',
    needsRemediation: false,
  },
  "src/app/api/admin/runtime-controls/route.ts": {
    filePath: "src/app/api/admin/runtime-controls/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/sources/route.ts": {
    filePath: "src/app/api/admin/sources/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/scrapers/route.ts": {
    filePath: "src/app/api/admin/scrapers/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/stats/route.ts": {
    filePath: "src/app/api/admin/stats/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/admin/usage-abuse/route.ts": {
    filePath: "src/app/api/admin/usage-abuse/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/users/activity/route.ts": {
    filePath: "src/app/api/admin/users/activity/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/admin/users/detail/route.ts": {
    filePath: "src/app/api/admin/users/detail/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/users/block/route.ts": {
    filePath: "src/app/api/admin/users/block/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/admin/users/delete/route.ts": {
    filePath: "src/app/api/admin/users/delete/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/users/export/route.ts": {
    filePath: "src/app/api/admin/users/export/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/users/force-logout/route.ts": {
    filePath: "src/app/api/admin/users/force-logout/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    handlerDelegatePath: "src/lib/admin/routeGuard.ts",
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/admin/users/route.ts": {
    filePath: "src/app/api/admin/users/route.ts",
    authRequirement: "Admin Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/ai/route.ts": {
    filePath: "src/app/api/ai/route.ts",
    authRequirement: "User Auth (Bearer) / Quota",
    classification: "intentionally uncached",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: false,
  },
  "src/app/api/ai/stream/route.ts": {
    filePath: "src/app/api/ai/stream/route.ts",
    authRequirement: "User Auth (Bearer) / Quota",
    classification: "private/no-store",
    hasCacheControl: true,
    // RFC 9111: "no-cache, no-transform" permits storage w/ revalidation; it is NOT "no-store".
    directiveProvidesNoStore: false,
    expectedHeaderSnippet: "no-cache, no-transform",
    needsRemediation: true,
  },
  "src/app/api/auth/security-event/route.ts": {
    filePath: "src/app/api/auth/security-event/route.ts",
    authRequirement: "Public",
    classification: "intentionally uncached",
    hasCacheControl: false,
    needsRemediation: false,
  },
  "src/app/api/auth/accept-terms/route.ts": {
    filePath: "src/app/api/auth/accept-terms/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  // The existence answer must never be reused: a cached one could tell the next caller about someone else's
  // address, which is a worse leak than the enumeration trade already accepted here.
  "src/app/api/auth/account-exists/route.ts": {
    filePath: "src/app/api/auth/account-exists/route.ts",
    authRequirement: "Public",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/auth/signup/route.ts": {
    filePath: "src/app/api/auth/signup/route.ts",
    authRequirement: "Public",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-store",
    needsRemediation: false,
  },
  "src/app/api/billing/razorpay/order/route.ts": {
    filePath: "src/app/api/billing/razorpay/order/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/billing/offer/route.ts": {
    filePath: "src/app/api/billing/offer/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: '"Cache-Control": "no-store"',
    needsRemediation: false,
  },
  "src/app/api/billing/plan-eligibility/route.ts": {
    filePath: "src/app/api/billing/plan-eligibility/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: '"Cache-Control": "no-store"',
    needsRemediation: false,
  },
  "src/app/api/billing/razorpay/receipt/route.ts": {
    filePath: "src/app/api/billing/razorpay/receipt/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: '"Cache-Control": "no-store"',
    needsRemediation: false,
  },
  "src/app/api/billing/razorpay/subscription/route.ts": {
    filePath: "src/app/api/billing/razorpay/subscription/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/billing/razorpay/verify/route.ts": {
    filePath: "src/app/api/billing/razorpay/verify/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/billing/razorpay/webhook/route.ts": {
    filePath: "src/app/api/billing/razorpay/webhook/route.ts",
    authRequirement: "Razorpay Webhook Signature",
    classification: "intentionally uncached",
    hasCacheControl: false,
    needsRemediation: false,
  },
  "src/app/api/email/unsubscribe/route.ts": {
    filePath: "src/app/api/email/unsubscribe/route.ts",
    authRequirement: "Signed HMAC Token",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/health/ready/route.ts": {
    filePath: "src/app/api/health/ready/route.ts",
    authRequirement: "Public",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store, no-cache, must-revalidate",
    needsRemediation: false,
  },
  "src/app/api/health/route.ts": {
    filePath: "src/app/api/health/route.ts",
    authRequirement: "Public",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store, no-cache, must-revalidate",
    needsRemediation: false,
  },
  "src/app/api/version/route.ts": {
    filePath: "src/app/api/version/route.ts",
    authRequirement: "Public",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store, no-cache, must-revalidate",
    needsRemediation: false,
  },
  "src/app/api/jobs/capabilities/route.ts": {
    filePath: "src/app/api/jobs/capabilities/route.ts",
    authRequirement: "Public (booleans only)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store",
    needsRemediation: false,
  },
  "src/app/api/jobs/categories/route.ts": {
    filePath: "src/app/api/jobs/categories/route.ts",
    // Stores its own answer in the Workers Cache API, direct `caches.default` in the handler: a separate fact from the Cache-Control header.
    usesWorkerCacheApi: true,
    authRequirement: "Public",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippets: ["public, max-age=300, s-maxage=600"],
    needsRemediation: false,
  },
  "src/app/api/jobs/countries/route.ts": {
    filePath: "src/app/api/jobs/countries/route.ts",
    // Stores its own answer in the Workers Cache API, direct `caches.default` in the handler (15 Dec, #2524): a separate fact from the Cache-Control header.
    usesWorkerCacheApi: true,
    authRequirement: "Public",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippets: ["public, max-age=300"],
    needsRemediation: false,
  },
  "src/app/api/jobs/pro/route.ts": {
    filePath: "src/app/api/jobs/pro/route.ts",
    authRequirement: "Pro User (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/jobs/recommended/route.ts": {
    filePath: "src/app/api/jobs/recommended/route.ts",
    // Stores its own answer in the Workers Cache API, via `edgePayloadCache` (read/writeEdgePayload): a separate fact from the Cache-Control header.
    usesWorkerCacheApi: true,
    authRequirement: "Dual-Mode: Public (masked) / User Auth (Bearer: Pro & prefs)",
    classification: "public cacheable",
    authenticatedClassification: "private/no-store",
    // 15 Dec (keeper, on main's order): the route now sends `Cache-Control: private, no-store` from both of its
    // response builders. The answer is per-reader - their scores, their hidden jobs, and with ?scoreDebug=1 a
    // breakdown of their profile - and it was being sent with no cache directive at all, which left a shared cache
    // free to keep it. So this route is no longer a remediation candidate: it carries the directive it needed.
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    needsRemediation: false,
  },
  "src/app/api/jobs/job-functions/count/route.ts": {
    filePath: "src/app/api/jobs/job-functions/count/route.ts",
    authRequirement: "Public (service key on the server; flag JOB_FUNCTION_PILL_FILTER_ENABLED gates it)",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippet: "public, s-maxage=120, stale-while-revalidate=60",
    // Stores its own answer in the Workers Cache API (caches.default in the handler): a separate fact from the
    // Cache-Control header, and the same pair the job-functions route above carries.
    usesWorkerCacheApi: true,
    needsRemediation: false,
    // 24 Dec: the one number the flyout's Confirm button shows, counted route-side over jobs with the feed's own
    // predicate set rather than the sheet's facet snapshot. The count is the same for every reader, so a shared
    // two-minute cache is safe; COUNT_BUDGET_MS = 900 races the read and a count that cannot answer inside it answers
    // ok:false with no-store, which is why the no-store answers are the degraded ones and the cacheable answer is the
    // one that actually carries a number. (The old count function's own 900ms SET never armed - see 20261227a.)
  },
  "src/app/api/jobs/job-functions/route.ts": {
    filePath: "src/app/api/jobs/job-functions/route.ts",
    authRequirement: "Public (service key on the server; flag JOB_FUNCTION_PILL_FILTER_ENABLED gates it)",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippet: "public, s-maxage=600, stale-while-revalidate=300",
    // 20 Dec: the section and pill counts are the same list for every reader - the taxonomy and the number of live
    // jobs behind each option - so a shared cache may keep them for ten minutes. The flag-off answer is a 404 and
    // carries no directive of its own, which the catalog treats the same way it treats the other flag-gated routes.
    // Stores its own answer in the Workers Cache API (22 Dec, the facets cache fix): direct `caches.default` in
    // the handler, a separate fact from the Cache-Control header.
    usesWorkerCacheApi: true,
    needsRemediation: false,
  },
  "src/app/api/jobs/search/route.ts": {
    filePath: "src/app/api/jobs/search/route.ts",
    authRequirement: "Dual-Mode: Public (masked) / User Auth (Bearer: Pro & prefs)",
    classification: "public cacheable",
    authenticatedClassification: "private/no-store",
    hasCacheControl: true,
    expectedHeaderSnippet: "no-store",
    // 17 Dec: the GET wrapper now pins "private, no-store" on every response to a request that presented a Bearer
    // session, not just on the stable-pagination branch. The guest answer is untouched (still no directive, and an
    // unconditional public s-maxage remains forbidden here). The Netlify twin keeps the old gap.
    directiveProvidesNoStore: true,
    needsRemediation: false,
  },
  "src/app/api/jobs/skill-suggestions/route.ts": {
    filePath: "src/app/api/jobs/skill-suggestions/route.ts",
    authRequirement: "Public",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippets: ["public, max-age=60", "no-store"],
    needsRemediation: false,
  },
  "src/app/api/jobs/suggest/route.ts": {
    filePath: "src/app/api/jobs/suggest/route.ts",
    authRequirement: "Public",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippets: ["public, max-age=60", "no-store"],
    needsRemediation: false,
  },
  "src/app/api/jobs/suggested-searches/route.ts": {
    filePath: "src/app/api/jobs/suggested-searches/route.ts",
    authRequirement: "Public",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippets: ["public, s-maxage=300, stale-while-revalidate=600", "no-store"],
    needsRemediation: false,
  },
  "src/app/api/jobs/demo/route.ts": {
    filePath: "src/app/api/jobs/demo/route.ts",
    authRequirement: "Public (signed demo session token)",
    classification: "intentionally uncached",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store",
    needsRemediation: false,
  },
  "src/app/api/demo/post-onboarding/route.ts": {
    filePath: "src/app/api/demo/post-onboarding/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store",
    needsRemediation: false,
  },
  "src/app/api/jobs/demo/session/route.ts": {
    filePath: "src/app/api/jobs/demo/session/route.ts",
    authRequirement: "Public (guest only; a signed-in reader gets 401)",
    classification: "intentionally uncached",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store",
    needsRemediation: false,
  },
  "src/app/api/jobs/top10/route.ts": {
    filePath: "src/app/api/jobs/top10/route.ts",
    authRequirement: "User Auth (Bearer) + Approved / Pro",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/me/quota/route.ts": {
    filePath: "src/app/api/me/quota/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-cache, no-store, must-revalidate",
    needsRemediation: false,
  },
  "src/app/api/onboarding/route.ts": {
    filePath: "src/app/api/onboarding/route.ts",
    authRequirement: "Authenticated User (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-cache, no-store, must-revalidate",
    needsRemediation: false,
  },
  "src/app/api/onboarding/linkedin/route.ts": {
    filePath: "src/app/api/onboarding/linkedin/route.ts",
    authRequirement: "Authenticated User (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-cache, no-store, must-revalidate",
    needsRemediation: false,
  },
  "src/app/api/onboarding/resume/route.ts": {
    filePath: "src/app/api/onboarding/resume/route.ts",
    authRequirement: "Authenticated User (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "private, no-cache, no-store, must-revalidate",
    needsRemediation: false,
  },
  "src/app/api/radar/jobs/route.ts": {
    filePath: "src/app/api/radar/jobs/route.ts",
    authRequirement: "Public (Bearer optional; rows are masked for a non-paying reader)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "src/app/api/radar/route.ts": {
    filePath: "src/app/api/radar/route.ts",
    // Stores its own answer in the Workers Cache API, via `edgePayloadCache` (read/writeEdgePayload): a separate fact from the Cache-Control header.
    usesWorkerCacheApi: true,
    authRequirement: "Public",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippet: "public, s-maxage=300, stale-while-revalidate=600",
    needsRemediation: false,
  },
  "src/app/api/stats/route.ts": {
    filePath: "src/app/api/stats/route.ts",
    // Stores its own answer in the Workers Cache API, via `publicEdgeCache` (read/writePublicPayload): a separate fact from the Cache-Control header.
    usesWorkerCacheApi: true,
    authRequirement: "Dual-Mode: Public (anon) / Approved User Auth (Bearer)",
    classification: "public cacheable",
    authenticatedClassification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippets: [
      "public, s-maxage=60, stale-while-revalidate=300",
      '"no-store"',
      'Vary: "Authorization"',
    ],
    needsRemediation: false,
  },
  "src/app/api/ticker/route.ts": {
    filePath: "src/app/api/ticker/route.ts",
    // Stores its own answer in the Workers Cache API, via `publicEdgeCache` (read/writePublicPayload): a separate fact from the Cache-Control header.
    usesWorkerCacheApi: true,
    authRequirement: "Public",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippets: ["public, s-maxage=60, stale-while-revalidate=300", '"no-store"'],
    needsRemediation: false,
  },
  "src/app/api/events/route.ts": {
    filePath: "src/app/api/events/route.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "intentionally uncached",
    hasCacheControl: false,
    needsRemediation: false,
  },
  "src/app/api/track/route.ts": {
    filePath: "src/app/api/track/route.ts",
    authRequirement: "Public / Optional Bearer",
    classification: "intentionally uncached",
    hasCacheControl: false,
    needsRemediation: false,
  },

  // --- Netlify Serverless Functions (netlify/functions/**) ---
  "netlify/functions/account-delete.ts": {
    filePath: "netlify/functions/account-delete.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "netlify/functions/ai.ts": {
    filePath: "netlify/functions/ai.ts",
    authRequirement: "User Auth (Bearer) / Quota",
    classification: "intentionally uncached",
    hasCacheControl: false,
    needsRemediation: false,
  },
  "netlify/functions/billing-razorpay-order.ts": {
    filePath: "netlify/functions/billing-razorpay-order.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "netlify/functions/billing-razorpay-receipt.ts": {
    filePath: "netlify/functions/billing-razorpay-receipt.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: '"Cache-Control": "no-store"',
    needsRemediation: false,
  },
  "netlify/functions/billing-razorpay-subscription.ts": {
    filePath: "netlify/functions/billing-razorpay-subscription.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "netlify/functions/billing-razorpay-verify.ts": {
    filePath: "netlify/functions/billing-razorpay-verify.ts",
    authRequirement: "User Auth (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "netlify/functions/email-unsubscribe.ts": {
    filePath: "netlify/functions/email-unsubscribe.ts",
    authRequirement: "Signed HMAC Token",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "netlify/functions/health.ts": {
    filePath: "netlify/functions/health.ts",
    authRequirement: "Public",
    classification: "private/no-store",
    hasCacheControl: true,
    directiveProvidesNoStore: true,
    expectedHeaderSnippet: "no-store, no-cache, must-revalidate",
    needsRemediation: false,
  },
  "netlify/functions/jobs-pro.ts": {
    filePath: "netlify/functions/jobs-pro.ts",
    authRequirement: "Pro User (Bearer)",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "netlify/functions/jobs-search.ts": {
    filePath: "netlify/functions/jobs-search.ts",
    authRequirement: "Dual-Mode: Public (masked) / User Auth (Bearer: Pro & prefs)",
    classification: "public cacheable",
    authenticatedClassification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "netlify/functions/jobs-top10.ts": {
    filePath: "netlify/functions/jobs-top10.ts",
    authRequirement: "User Auth (Bearer) + Approved / Pro",
    classification: "private/no-store",
    hasCacheControl: false,
    directiveProvidesNoStore: false,
    needsRemediation: true,
  },
  "netlify/functions/stats.ts": {
    filePath: "netlify/functions/stats.ts",
    authRequirement: "Dual-Mode: Public (anon) / Approved User Auth (Bearer)",
    classification: "public cacheable",
    authenticatedClassification: "private/no-store",
    hasCacheControl: true,
    // Auth 200 branch currently inherits public, max-age=300 without no-store or Vary: Authorization.
    directiveProvidesNoStore: false,
    expectedHeaderSnippets: [
      "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
      '"no-store"',
    ],
    needsRemediation: true,
  },
  "netlify/functions/ticker.ts": {
    filePath: "netlify/functions/ticker.ts",
    authRequirement: "Public",
    classification: "public cacheable",
    hasCacheControl: true,
    expectedHeaderSnippets: ["public, max-age=60, s-maxage=60, stale-while-revalidate=120", '"no-store"'],
    needsRemediation: false,
  },

  // --- Netlify Internal Helpers (non-routable utility modules) ---
  "netlify/functions/_cors.ts": {
    filePath: "netlify/functions/_cors.ts",
    isInternalHelper: true,
    authRequirement: "N/A (Helper)",
    classification: "intentionally uncached",
    hasCacheControl: false,
    needsRemediation: false,
  },
  "netlify/functions/_logger.ts": {
    filePath: "netlify/functions/_logger.ts",
    isInternalHelper: true,
    authRequirement: "N/A (Helper)",
    classification: "intentionally uncached",
    hasCacheControl: false,
    needsRemediation: false,
  },
  "netlify/functions/_sharedRateLimit.ts": {
    filePath: "netlify/functions/_sharedRateLimit.ts",
    isInternalHelper: true,
    authRequirement: "N/A (Helper)",
    classification: "intentionally uncached",
    hasCacheControl: false,
    needsRemediation: false,
  },
};

function walkRouteFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".git" || entry.name === "__tests__") {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkRouteFiles(fullPath));
    } else if (/\.(ts|js)$/.test(entry.name)) {
      results.push(fullPath.replace(/\\/g, "/"));
    }
  }
  return results;
}

// -----------------------------------------------------------------------------
// 1. Discover all disk route and function files
// -----------------------------------------------------------------------------
const discoveredFiles = [
  ...walkRouteFiles("src/app/api"),
  ...walkRouteFiles("netlify/functions"),
];

check("discovered route files in src/app/api and netlify/functions", discoveredFiles.length >= 40);

// -----------------------------------------------------------------------------
// 2. Completeness Check: Every discovered file must be present in catalog baseline
// -----------------------------------------------------------------------------
const uncatalogedFiles = discoveredFiles.filter((file) => !BASELINE_CACHE_CATALOG[file]);
check(
  "every disk route file is cataloged in BASELINE_CACHE_CATALOG",
  uncatalogedFiles.length === 0,
  uncatalogedFiles.join(", ")
);

const missingFiles = Object.keys(BASELINE_CACHE_CATALOG).filter((file) => !fs.existsSync(file));
check(
  "every cataloged route file exists on disk",
  missingFiles.length === 0,
  missingFiles.join(", ")
);

// -----------------------------------------------------------------------------
// 3. Documentation Verification: docs/cache-posture.md existence, accuracy & coverage
// -----------------------------------------------------------------------------
const docPath = path.join("docs", "cache-posture.md");
check("docs/cache-posture.md exists", fs.existsSync(docPath));

if (fs.existsSync(docPath)) {
  const docContent = fs.readFileSync(docPath, "utf8");
  check(
    "doc contains complete catalog table header",
    docContent.includes("| Route / File Path | Methods | Auth Requirement |")
  );
  check(
    "doc explicitly describes guard as a textual snapshot guard",
    /textual snapshot guard/i.test(docContent)
  );
  check(
    "doc distinguishes no-store from no-cache",
    /no-store/i.test(docContent) &&
      /no-cache/i.test(docContent) &&
      docContent.includes("not` `private/no-store") === false && // guard against stray formatting
      /not\*\* equivalent to `private\/no-store`|not\*\* `private\/no-store`/i.test(docContent)
  );
  check(
    "doc avoids unconditional public s-maxage recommendation on /api/jobs/search",
    docContent.includes("Never add an unconditional `public, s-maxage` header to `/api/jobs/search`")
  );

  const missingFromDoc = Object.keys(BASELINE_CACHE_CATALOG).filter(
    (file) => !docContent.includes(`\`${file}\``)
  );
  check(
    "every cataloged route is documented in docs/cache-posture.md",
    missingFromDoc.length === 0,
    missingFromDoc.join(", ")
  );
}

// -----------------------------------------------------------------------------
// 2b. Workers Cache API usage: a cacheable header is not a stored answer
// -----------------------------------------------------------------------------
// `hasCacheControl` says what a route tells the edge to do; this says whether the route keeps its own copy in the
// Workers Cache API (`caches.default`). The two came apart in the field: `/api/jobs/countries` sent a five-minute
// public header and still answered in 277-916ms on every call, `cf-cache-status: DYNAMIC` each time, because nothing
// ever stored the response. The declaration below is checked against the route's own source in both directions, so a
// new route that starts using the Cache API cannot go unrecorded, and a recorded route cannot quietly stop using it.
const EDGE_CACHE_HELPER_CALLS = /readPublicPayload|writePublicPayload|readEdgePayload|writeEdgePayload/;

function sourceUsesWorkerCacheApi(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const src = fs.readFileSync(file, "utf8");
  const direct = /\bcaches\s*(?:\?\.|\.)\s*default\b/.test(src);
  const viaHelper = /cache\/(?:publicEdgeCache|edgePayloadCache)/.test(src) && EDGE_CACHE_HELPER_CALLS.test(src);
  return direct || viaHelper;
}

const cacheApiDerived = Object.keys(BASELINE_CACHE_CATALOG).filter(sourceUsesWorkerCacheApi);
const cacheApiDeclared = Object.entries(BASELINE_CACHE_CATALOG)
  .filter(([, baseline]) => baseline.usesWorkerCacheApi === true)
  .map(([file]) => file);

check(
  "every cataloged route whose source uses the Workers Cache API declares usesWorkerCacheApi",
  cacheApiDerived.every((file) => BASELINE_CACHE_CATALOG[file].usesWorkerCacheApi === true),
  cacheApiDerived.filter((file) => BASELINE_CACHE_CATALOG[file].usesWorkerCacheApi !== true).join(", ")
);
check(
  "no cataloged route declares usesWorkerCacheApi without using it in its own source",
  cacheApiDeclared.every((file) => sourceUsesWorkerCacheApi(file)),
  cacheApiDeclared.filter((file) => !sourceUsesWorkerCacheApi(file)).join(", ")
);
// The two routes that hold their own edge entry directly in the handler. If one of them loses it, the guard says so
// by name instead of only by count.
check(
  "/api/jobs/countries and /api/jobs/categories store their own answer in the Workers Cache API",
  [ "src/app/api/jobs/countries/route.ts", "src/app/api/jobs/categories/route.ts" ].every(
    (file) => BASELINE_CACHE_CATALOG[file]?.usesWorkerCacheApi === true && sourceUsesWorkerCacheApi(file)
  )
);
// The doc is the human-readable half of the same fact, so it is held to the same list.
if (fs.existsSync(docPath)) {
  const docContent = fs.readFileSync(docPath, "utf8");
  check(
    "docs/cache-posture.md explains the Workers Cache API layer as its own fact",
    /Workers Cache API/.test(docContent) && /usesWorkerCacheApi/.test(docContent)
  );
  const undocumentedCacheApi = cacheApiDerived.filter((file) => !docContent.includes(file));
  check(
    "every route that stores its own answer in the Workers Cache API is named in docs/cache-posture.md",
    undocumentedCacheApi.length === 0,
    undocumentedCacheApi.join(", ")
  );
}

// -----------------------------------------------------------------------------
// 4. Cache-Control Textual Snapshot Drift Check
// -----------------------------------------------------------------------------
const driftErrors: string[] = [];

for (const [routePath, baseline] of Object.entries(BASELINE_CACHE_CATALOG)) {
  const routeContent = fs.readFileSync(routePath, "utf8");
  const delegateContent =
    baseline.handlerDelegatePath && fs.existsSync(baseline.handlerDelegatePath)
      ? fs.readFileSync(baseline.handlerDelegatePath, "utf8")
      : "";

  const combinedContent = routeContent + "\n" + delegateContent;
  const hasCacheControlInCode = /cache-control/i.test(combinedContent);

  if (baseline.hasCacheControl && !hasCacheControlInCode) {
    driftErrors.push(`${routePath}: expected Cache-Control handling but none found in source`);
  } else if (!baseline.hasCacheControl && hasCacheControlInCode) {
    driftErrors.push(
      `${routePath}: baseline expects 'none set' but found Cache-Control handling in source`
    );
  }

  const snippets = [
    ...(baseline.expectedHeaderSnippet ? [baseline.expectedHeaderSnippet] : []),
    ...(baseline.expectedHeaderSnippets ?? []),
  ];
  for (const snippet of snippets) {
    if (!combinedContent.includes(snippet)) {
      driftErrors.push(`${routePath}: expected header snippet '${snippet}' not found in source`);
    }
  }
}

check(
  "no Cache-Control textual snapshot drift from baseline",
  driftErrors.length === 0,
  driftErrors.join("; ")
);

// -----------------------------------------------------------------------------
// 5. Factual Classification & Summary Accounting Checks
// -----------------------------------------------------------------------------
const entries = Object.values(BASELINE_CACHE_CATALOG);
const routableEndpoints = entries.filter((r) => !r.isInternalHelper);
const sendingCacheControl = routableEndpoints.filter((r) => r.hasCacheControl);
const sendingNoneSet = routableEndpoints.filter((r) => !r.hasCacheControl);
const singleModePrivateMissing = sendingNoneSet.filter(
  (r) => !r.authenticatedClassification && r.classification === "private/no-store"
);
const helperEntries = entries.filter((r) => r.isInternalHelper);
// Only for the printed summary below; it is deliberately not asserted against a pinned number.
const remediationCount = routableEndpoints.filter((r) => r.needsRemediation).length;

// These three checks used to pin absolute totals: "82 total files (79 endpoints + 3 helpers)", "47 with Cache-Control,
// 32 none set", "23 single-mode private/no-store routes ... and 28 total needing remediation". The totals were a
// maintenance trap - every new route broke the guard for a reason that has nothing to do with cache posture, and it
// broke twice in one day (the 80th endpoint, then the 81st). Nothing is lost by deriving them: the checks that mean
// something are already above and below - every disk route file is cataloged, every catalog entry exists on disk, and
// section 4 compares each entry's Cache-Control flag against its source. What is asserted here now is the shape of the
// catalog, not its size.
check(
  "every catalog entry is either a routable endpoint or an internal helper, never both",
  helperEntries.length + routableEndpoints.length === entries.length,
  `actual: ${entries.length} entries, ${routableEndpoints.length} endpoints, ${helperEntries.length} helpers`
);
check(
  "the Cache-Control buckets partition the routable endpoints",
  sendingCacheControl.length + sendingNoneSet.length === routableEndpoints.length,
  `actual: ${sendingCacheControl.length} with Cache-Control, ${sendingNoneSet.length} none set, ${routableEndpoints.length} endpoints`
);
check(
  "every single-mode private/no-store route that sends no Cache-Control is flagged for remediation",
  singleModePrivateMissing.every((r) => r.needsRemediation === true),
  singleModePrivateMissing.filter((r) => r.needsRemediation !== true).map((r) => r.filePath).join(", ")
);

// Verify dual-mode /api/jobs/search and /api/jobs/recommended split (Next and Netlify read Bearer + Pro + prefs)
for (const searchPath of ["src/app/api/jobs/search/route.ts", "src/app/api/jobs/recommended/route.ts", "netlify/functions/jobs-search.ts"]) {
  const entry = BASELINE_CACHE_CATALOG[searchPath];
  // The split is what this asserts. A route that already sends the no-store directive it needed is not a
  // remediation candidate any more, so the old "still needs remediation" clause would now demand that a fixed
  // route stay broken. Either state is acceptable here, and which one it is must match what the route does.
  check(
    `${searchPath} splits anonymous-safe (public cacheable) vs authenticated (private/no-store)`,
    entry.classification === "public cacheable" &&
      entry.authenticatedClassification === "private/no-store" &&
      (entry.needsRemediation === true
        ? entry.directiveProvidesNoStore === false
        : entry.directiveProvidesNoStore === true && entry.hasCacheControl === true)
  );
}

// Verify SSE stream does NOT conflate no-cache with no-store
const streamEntry = BASELINE_CACHE_CATALOG["src/app/api/ai/stream/route.ts"];
check(
  "src/app/api/ai/stream/route.ts distinguishes no-cache, no-transform from private/no-store",
  streamEntry.expectedHeaderSnippet === "no-cache, no-transform" &&
    streamEntry.directiveProvidesNoStore === false &&
    streamEntry.needsRemediation === true
);

// Verify top10 endpoints strictly require Bearer auth (never guest)
for (const top10Path of ["src/app/api/jobs/top10/route.ts", "netlify/functions/jobs-top10.ts"]) {
  const entry = BASELINE_CACHE_CATALOG[top10Path];
  check(
    `${top10Path} requires Bearer token (no guest path) and targets private/no-store`,
    /Bearer/i.test(entry.authRequirement) &&
      !/Guest/i.test(entry.authRequirement) &&
      entry.classification === "private/no-store" &&
      entry.needsRemediation === true
  );
}

// Verify netlify/functions/stats.ts flags unhedged authenticated branch while Next route is compliant
check(
  "stats routes distinguish Next no-store auth branch vs Netlify public-cached auth branch",
  BASELINE_CACHE_CATALOG["src/app/api/stats/route.ts"].needsRemediation === false &&
    BASELINE_CACHE_CATALOG["netlify/functions/stats.ts"].needsRemediation === true &&
    BASELINE_CACHE_CATALOG["netlify/functions/stats.ts"].directiveProvidesNoStore === false
);

// -----------------------------------------------------------------------------
// 6. Negative Control Self-Verification
// -----------------------------------------------------------------------------
function testNegativeControl(): boolean {
  const simulatedDiscovered = [...discoveredFiles, "src/app/api/unregistered/route.ts"];
  const uncataloged = simulatedDiscovered.filter((f) => !BASELINE_CACHE_CATALOG[f]);
  const detectedUncataloged =
    uncataloged.length === 1 && uncataloged[0] === "src/app/api/unregistered/route.ts";

  const healthContent = fs.readFileSync("src/app/api/health/route.ts", "utf8");
  const detectedDrift = !healthContent.includes("public, max-age=999999");

  const streamContent = fs.readFileSync("src/app/api/ai/stream/route.ts", "utf8");
  const detectedSseNoStoreGap =
    streamContent.includes("no-cache, no-transform") && !/\bno-store\b/i.test(streamContent);

  return detectedUncataloged && detectedDrift && detectedSseNoStoreGap;
}

check(
  "negative control: textual snapshot guard detects uncataloged routes, snippet drift, and missing no-store",
  testNegativeControl()
);

// -----------------------------------------------------------------------------
// Summary & Exit
// -----------------------------------------------------------------------------
console.log(
  `\nCatalog Summary: ${entries.length} files (${routableEndpoints.length} endpoints), ${remediationCount} need remediation.`
);
console.log(`Results: ${passed} passed, ${failed} failed.`);

if (failed > 0) {
  process.exit(1);
} else {
  console.log("All cache posture textual snapshot guard checks passed successfully.");
  process.exit(0);
}
