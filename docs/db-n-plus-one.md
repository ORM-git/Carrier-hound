# N+1 query guard baseline (Database sheet: N+1 Queries)

Request-path and cron code must not run per-record Supabase queries inside
loops over unbounded collections. `src/lib/__tests__/nPlusOneGuard.test.ts`
scans `src/app/api/**/route.ts` and `src/lib/**/*.ts` with a brace-aware
loop-body analysis and fails CI on any loop+await-query pattern that is
not classified here, or on a classified entry that no longer matches the
code (stale baseline). Add the justification - or fix the query - in the
same PR that introduces the pattern.

Measured 7 Nov 2026: 7 patterns, all bounded fan-out except the one
flagged cron follow-up below.

| Location | Loop | Classification |
| --- | --- | --- |
| `src/lib/account/deleteHandler.ts` | `for (const sub of subs)` | Bounded: iterates the user's own subscriptions (a user holds at most a couple); each cancel must be per-subscription. |
| `src/lib/account/deleteHandler.ts` | `for (const table of ACCOUNT_DELETE_USER_ID_TABLES)` | Bounded: iterates a fixed constant list of account tables (one delete per table, by design). |
| `src/lib/account/deleteHandler.ts` | `for (const emailTable of ACCOUNT_DELETE_EMAIL_TABLES)` | Bounded: same fixed constant table-list fan-out. |
| `src/lib/admin/adminOps.ts` | `for (const t of ACCOUNT_DELETE_USER_ID_TABLES)` | Bounded: admin delete of one user walks the same fixed constant account-table list as self-serve delete (one delete per table). |
| `src/lib/admin/adminOps.ts` | `for (const t of ACCOUNT_DELETE_EMAIL_TABLES)` | Bounded: same fixed constant email-table list. |
| `src/lib/account/exportHandler.ts` | `for (const table of ACCOUNT_EXPORT_USER_ID_TABLES)` | Bounded: fixed constant table-list fan-out for export. |
| `src/lib/account/exportHandler.ts` | `for (const table of ACCOUNT_EXPORT_EMAIL_TABLES)` | Bounded: fixed constant table-list fan-out for export. |
| `src/lib/events/failedEvents.ts` | `for (const event of events)` | Bounded: retry-queue batch processor; the loop iterates one fetched batch of dead-letter events (batch size capped by the select limit), and per-event state transitions are individual updates by design. |
| `src/app/api/admin/promo-codes/route.ts` | `for (let i = 0; i < MAX_TRIES; i++)` | Bounded: a retry loop, not per-record. At most 5 tries (MAX_TRIES) to find a free random code name after a unique-key clash; normally one pass. Admin-only, one code per request. |
| `src/lib/billing/pendingMandate.ts` | `for (const invoice of paid)` | Bounded: the paid invoices of one Razorpay subscription (at most its total_count, 52 for weekly; normally one) when a stale pending mandate turns out to be paid. Each payment must go through the idempotent per-payment `fulfil_subscription_renewal` RPC; rare reconcile path, not a hot path. |
| `src/lib/companies/logoQueue.ts` | `for (let i = 0; i < unique.length; i += BATCH)` | Bounded batching, not per-record: the loop walks the id list in slices of 500 and makes ONE `enqueue_company_logos` RPC per slice (a set-based call), so N ids cost ceil(N/500) round trips. Callers pass one ingest run's company ids; fail-open and stops on the first error. |
| `src/lib/jobs/service.ts` | `for (let attempt = 1; ; attempt += 1)` | Bounded poll, not per-record: at most one wait per page load, polling `getSession()` every 300ms until a session arrives or the page's bootstrap budget (6s) runs out. It exists so a cold load's token refresh does not cost the Pro enrichment; the loop is over time, not over rows, and a shared promise means later pages of the same load do not start another. |

<!-- guard-entries: file | loop-header-text, parsed by nPlusOneGuard.test.ts -->
```guard
pattern: src/lib/account/deleteHandler.ts | for (const sub of subs)
pattern: src/lib/account/deleteHandler.ts | for (const table of ACCOUNT_DELETE_USER_ID_TABLES)
pattern: src/lib/account/deleteHandler.ts | for (const emailTable of ACCOUNT_DELETE_EMAIL_TABLES)
pattern: src/lib/admin/adminOps.ts | for (const t of ACCOUNT_DELETE_USER_ID_TABLES)
pattern: src/lib/admin/adminOps.ts | for (const t of ACCOUNT_DELETE_EMAIL_TABLES)
pattern: src/lib/account/exportHandler.ts | for (const table of ACCOUNT_EXPORT_USER_ID_TABLES)
pattern: src/lib/account/exportHandler.ts | for (const table of ACCOUNT_EXPORT_EMAIL_TABLES)
pattern: src/lib/events/failedEvents.ts | for (const event of events)
pattern: src/lib/billing/pendingMandate.ts | for (const invoice of paid)
pattern: src/lib/companies/logoQueue.ts | for (let i = 0; i < unique.length; i += BATCH)
pattern: src/app/api/admin/promo-codes/route.ts | for (let i = 0; i < MAX_TRIES; i++)
pattern: src/lib/jobs/service.ts | for (let attempt = 1; ; attempt += 1)
```
