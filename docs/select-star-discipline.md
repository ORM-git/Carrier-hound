# SELECT * Discipline (Database sheet rank 73)

Static audit of every `.select("*")` call in `src/**` (`.ts` and `.tsx`, server and app code), as of
main after PR #401. The sheet evidence reads "Client queries column-list; RPCs
use SELECT * INTO record (acceptable)". The first half no longer holds: the
server code has 18 `.select("*")` call sites. This document records the
per-site decision so the discipline is explicit, and
`src/lib/__tests__/selectStarGuard.test.ts` fails CI if a new unreviewed
`.select("*")` appears.

Rule going forward: new queries MUST name their columns (`.select("id, status,
...")`). A full-row read needs a justification recorded in the table below AND
in the guard test's allowlist. RPC-side `SELECT * INTO record` variables remain
acceptable: they are plpgsql row variables, not wire payloads.

## Site classification

### Justified full-row reads (keep)

| Site (stable key) | Table | Why `*` is correct |
| --- | --- | --- |
| `src/lib/account/exportHandler.ts::handleAccountExportRequest::.select("*")#0` (line 163 at 24 Dec) | per-table loop | Data-export handler: the whole point is returning every column of the user's rows. A column list would silently drop fields added later. |
| `src/lib/account/exportHandler.ts::handleAccountExportRequest::.select("*")#1` (line 177 at 24 Dec) | per-table loop | Same export path, email-keyed tables. |
| `src/lib/account/deleteHandler.ts:418` | subscriptions | Reads the full row immediately before deletion so the audit record captures what was removed. (Narrowed on 23 Dec when the lane named the columns; kept here as the record of why the read was full-row while it existed.) |
| `src/lib/resume/storage.ts::getCandidateProfile::.select("*")#0` (line 159 at 24 Dec) | candidate_profiles | The fetched profile is returned whole to the caller. |

### Billing reads kept as `*` (owner to confirm)

(None - former verify fallback queries removed in favor of atomic SQL RPC fulfil_payment_order)

### Narrowed (done)

| Site | Table | Now reads |
| --- | --- | --- |
| `src/app/api/billing/razorpay/verify/route.ts:332` | user_addon_credits | Removed: JavaScript fallback removed in favor of atomic SQL RPC fulfil_payment_order. |
| `src/app/api/billing/razorpay/verify/route.ts:348` | subscriptions | Removed: JavaScript fallback removed in favor of atomic SQL RPC fulfil_payment_order. |
| `src/lib/billing/quota.ts:307` | subscriptions | `plan_id, current_period_start, current_period_end, created_at` (the only `sub.*` reads in getPlanQuota). |
| `src/lib/billing/quota.ts:325` | plans | The 10 plan columns the mapper copies (`code` ... `is_active`). Previously documented as 5; the code reads 10. |
| `src/lib/billing/subscription.ts:63` | subscriptions | `status, plan_id, current_period_end, grace_period_end` (the only reads in getProAccessStatus). |
| `src/lib/tracker/storage.ts` (tracker read path) | applications | The 14 columns the `TrackedApplication` mapper copies: `id, job_id, company, title, location, salary_text, comp_masked, apply_url, stage, notes, applied_at, follow_up_at, created_at, updated_at`. Was `*` until the read path was renamed to `readTrackedApplications` (18 Dec); the row was never returned whole, only mapped. |
| `src/lib/billing/subscription.ts:319` | subscriptions | The 12 columns getUserSubscription maps to UserSubscription. |
| `src/lib/billing/serverEntitlement.ts:53` | subscriptions | `status, plan_id, current_period_end, grace_period_end`. |
| `src/app/api/billing/razorpay/verify/route.ts:178` | payment_orders | `id, provider, mode, provider_order_id, plan_code, addon_code, amount_paise, status`. `mode` is added by `20261104b_payment_order_mode_isolation.sql`; the row is never returned in a response. |
| `src/app/api/billing/razorpay/verify/route.ts:493` | subscriptions | `status, current_period_start, current_period_end` (renewal/upgrade period math; the row is not returned in the response on this path). |
| `src/lib/auth/session.ts` (getUserPreferences) | user_preferences | The 13 columns the mapper consumes (`roles` ... `updated_at`); `src/lib/__tests__/userPreferencesColumns.test.ts` fails if a column the mapper reads is missing from the list. Same column names the search/top10 routes already select by name. |

### Bounded scans under review elsewhere (keep, tracked by rank 46)

| Site (stable key) | Table | Note |
| --- | --- | --- |
| `src/lib/cron/digestStorage.ts::getTodayDigest::.select("*")#0` (line 61 at 24 Dec) | daily_digests | Single latest digest row per user. |
| `src/lib/events/failedEvents.ts:670` | failed_events | Replay batch read (bounded batch, see rank 46 doc); the replay needs the full payload column set. |

## Guard

`selectStarGuard.test.ts` scans `src/**` (`.ts` and `.tsx`) for `.select("*")` /
`.select('*')` and fails when a call site is not in the allowlist above. To add
a site deliberately, add it here and to the allowlist in the same PR.

A site is keyed by where it is in the code, not by where it sits on the page:
`path::enclosingFunction::.select("*")#n`, with `n` counting that same statement
inside that function. The line number in this doc is a locator for a reader,
not the identity the guard matches on. Before row 340 the key was `path:line`,
so one import added above a reviewed site reported it as new, and naming that
site's columns then left the entry stale and failed the guard the other way
("expected 4 to be 5"). Both were false positives caused by code moving.
Adding a star select inside a function that already has one still reports the
new occurrence index, which is the review this guard exists to ask for.
