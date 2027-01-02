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

| `src/app/api/admin/mfa/recover/route.ts` | `for (const f of factors)` | Bounded: a verified admin's own TOTP factors (normally one, two while a stale factor is being replaced). Each delete is a Supabase Auth admin call, not a table read, and they are sequential on purpose so a partial failure leaves a known number removed rather than a race. |
| `src/app/api/jobs/recommended/route.ts` | `for (let i = 0; i < missingIds.length; i += LEAN_TEXT_CHUNK)` | Bounded batching, not per-record: the lean scoring-inputs path fetches description text for the rows on ONE page that carry no stored scoring inputs, in slices of 100 (the id list becomes the query string), so N rows cost ceil(N/100) round trips. Fail-closed: a chunk that errors stops the loop and the request is answered the non-lean way. |
| `src/app/api/jobs/recommended/route.ts` | `for (let i = 0; i < emptyIds.length; i += LEAN_TEXT_CHUNK)` | Bounded batching, not per-record (rows 345 and 629, 1 Jan 2027): the same path, for the rows whose `jobs.description` came back empty, read from `job_descriptions` in slices of 100. N rows cost ceil(N/100) round trips, at most five on the 500-row pool, under one deadline for all of them. Fail-soft: a row whose text does not arrive is ranked without it. |

| `src/lib/account/deleteHandler.ts` | `for (const order of (orders ?? []) as OrderRow[])` | Bounded, not an unbounded fan-out: the account's own `payment_orders` rows, read in ONE query above the loop, when an account is deleted. Each row needs its own write because the marker is merged into that row's existing metadata - a set-based update would replace the keys already there. Row 257, 2 Jan 2027. |
| `src/lib/account/deleteHandler.ts` | `for (let attempt = 1; attempt <= 2; attempt++)` | Bounded retry, not per-record: two attempts at ONE order's marker write, sequential on purpose. The retry exists because the first attempt may have failed, so it cannot be batched away without losing which order still needs the marker. The same shape the reconciler loop needed in #4555; this entry classifies this loop only, and #4555 needs its own line for its own loop. |
| `src/lib/auth/session.ts` | `for (let attempt = 0; attempt < 2; attempt++)` | Bounded retry, not per-record: two attempts at the signed-in user lookup, one request each, and the loop exists to give a timed-out first attempt one more chance inside a single deadline. Not a fan-out over a collection - the bound is the literal 2. |

<!-- guard-entries: file | loop-header-text, parsed by nPlusOneGuard.test.ts.
     A loop header that contains a pipe of its own - a union type such as Record<string, unknown> | null - writes that
     pipe as \| so the entry is not cut in half; every other pipe separates the file from the header. The parse is
     pinned by the cell "a header carrying an escaped pipe is read whole, not cut in half". -->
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
pattern: src/app/api/jobs/recommended/route.ts | for (let i = 0; i < missingIds.length; i += LEAN_TEXT_CHUNK)
pattern: src/app/api/jobs/recommended/route.ts | for (let i = 0; i < emptyIds.length; i += LEAN_TEXT_CHUNK)
pattern: src/app/api/admin/promo-codes/route.ts | for (let i = 0; i < MAX_TRIES; i++)
pattern: src/app/api/admin/mfa/recover/route.ts | for (const f of factors)
pattern: src/lib/account/deleteHandler.ts | for (const order of (orders ?? []) as OrderRow[])
pattern: src/lib/account/deleteHandler.ts | for (let attempt = 1; attempt <= 2; attempt++)
pattern: src/lib/auth/session.ts | for (let attempt = 0; attempt < 2; attempt++)
```

## The feed request's session read (19 Dec)

`src/lib/jobs/service.ts` used to retry the session read in a `for (let attempt = 0; attempt < 2; attempt++)` loop, and
that loop is gone: a null from `getSession()` does not throw, so the loop broke on the first read with no token and the
feed request went out unauthenticated. `sessionAccessToken()` now reads once and, if that read answers null or throws,
refreshes once - one read plus one refresh, sequential, bounded by construction rather than by a loop counter, so there
is no loop header left for this guard to watch. A throwing read is the same state as a null one for this caller (the
token is not in hand), which is why both are answered by the same single refresh: the loop's own recovery for a throw
is kept, without the loop.
