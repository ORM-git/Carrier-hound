# Hot-path complexity review (Backend sheet row: Big-O Hot-path Review)

Status: a code-reading review of the job listing path (Paths 1-3), plus the admin and cron paths below
(Paths 4-10). It changes no application code. Nothing here was measured, so no timing claim is made. The row stays
PARTIAL: the AI routes (`src/app/api/ai/route.ts`, `src/app/api/ai/stream/route.ts`) and the other cron scripts are
not reviewed, and no live `EXPLAIN` was run. Paths 1 and 2 described the browser branch of
`src/lib/jobs/service.ts`, which is deleted: the feed is route-only now and the ranking runs in
`/api/jobs/recommended`.

Existing measurement tools (not complexity analysis): `scripts/benchmark-query.ts` times a 500-row and a 100-row
jobs query, `scripts/k6-smoke.js` and `scripts/loadtest/cm-load.js` send read-only load to public pages and
`/api/stats`, and `docs/slo.md` and `docs/capacity-headroom.md` hold the targets and reporting.

## Path 1: the feed no longer ranks in the browser (path deleted)

`getLiveJobs` used to run a 250-row pool query for `sortBy: "match"`, score it with `computeFitDiagnostics`, sort it,
cap it per company and slice the page in the browser. That branch is deleted. `getLiveJobs` now fetches
`/api/jobs/recommended` (or `/api/jobs/search`), and the route owns the pool, the scoring and the per-company cap
server-side, bounded by `RECOMMENDED_POOL_SIZE`. Per-request in-process work on the client is the page it parses,
not the pool it used to score.

## Path 2: the full-corpus loader is deleted

`getAllActiveJobs` / `loadAllActiveJobs` (a count plus up to 3 chunks of 1000 rows, kept in a 5-minute TTL cache) had
no caller left once the feed became route-only, so it is gone. Nothing in the client reads the whole active table.

## Path 3: top ranked jobs (`getTopRankedJobsForCandidate`)

- Pro only (returns an empty list otherwise). It first posts to `/api/jobs/top10`. The fallback calls `getLiveJobs` with `pageSize` of at least 25, then scores and sorts
  the returned rows: O(n log n) for n at most the page size. Bounded by Path 1 plus a small sort.

## Paths 4-10: admin and cron paths (bounds read from code)

Each row names the bound that keeps the work from growing with table size. The "Guarded token" is a literal that
`src/lib/__tests__/hotPathReviewGuard.test.ts` looks for in the file, so removing or renaming a bound fails CI and
this table must then be re-reviewed. N is the number of rows in the source table.

| Path | File | Work as read | Bounded by | Guarded token |
| --- | --- | --- | --- | --- |
| 4. Admin user list (`getUsersManagementList`) | `src/lib/admin/analytics.ts` | Loads every auth user, every subscription, every blocked user and every page-view row up to caps, then filters and maps in memory: O(U + S + B + V) per request, plus the email filter over U | users `ADMIN_USERS_PAGE_CAP` 200 pages of 50 (10,000), subscriptions and blocked users 100 chunks of 1000, page views 50 chunks of 1000 | `ADMIN_USERS_PAGE_CAP = 200` |
| 5. Analytics stats (`getAnalyticsStats`) | `src/lib/admin/analytics.ts` | Reads page views in chunks inside a 7 or 30 day window and aggregates in memory: O(V) | `DB_PAGE_VIEWS_CHUNK_CAP` 50 chunks of 1000 (50,000 rows) | `DB_PAGE_VIEWS_CHUNK_CAP = 50` |
| 6. Billing overview (`getBillingOverview`) | `src/lib/admin/adminOps.ts` | One query for recent payment orders, one in-memory pass, 100 rows returned | `.limit(2000)` | `.limit(2000)` |
| 7. Scraper health (`getScraperHealth`) | `src/lib/admin/adminOps.ts` | One query for recent ingest runs, 30 returned | `.limit(60)` | `.limit(60)` |
| 8. AI usage (`getAiUsage`) | `src/lib/admin/adminOps.ts` | One query for AI generations in the window, then one in-memory pass grouped by day, feature and user: O(G) | `.limit(10000)` | `.limit(10000)` |
| 9. Admin error list | `src/app/api/admin/errors/route.ts` | One query for 7 days of error events, grouped in memory | `MAX_ROWS` 5000, and the response reports `truncated` | `const MAX_ROWS = 5000` |
| 10. Bounce intake cron | `scripts/bounce-intake-cron.ts` | One query for unprocessed bounce suspects, then one update per row | `MAX_ROWS_PER_RUN` 50 | `const MAX_ROWS_PER_RUN = 50` |

Also bounded by an explicit page size: admin jobs and companies search (`clampInt(..., 50, 1, 100)` in
`src/app/api/admin/jobs/route.ts` and `src/app/api/admin/companies/route.ts`, `.limit(limit)` in
`src/lib/admin/adminOps.ts`) and the audit log (limit 1 to 500).

Reading: every path above caps its read, so none grows without limit with N. The cost is the cap itself. Path 4 can
do up to about 10,000 + 100,000 + 100,000 + 50,000 row reads for one request in the worst case, over several round
trips, and it runs on an edge route, so it is the one to measure first. The caps are also coverage limits: past a cap
the extra rows are silently not counted (Path 9 reports `truncated`, Paths 4-8 do not).

## Things worth a closer look (not changed here)

1. The route scores the pool on every match-sorted request (Path 1 now lives there). A cache for repeated identical
   candidates would cut that work, but it would be a behavior change and is a separate decision.
2. The OR of `ilike` terms is the likely database cost. Check with `EXPLAIN (ANALYZE)` on a copy or the owner's
   database before adding any index (owner step, no change made here).

## What stays unproven

- Any real timing, query plan or index use. The benchmark and k6 tools measure speed but were not run for this doc.
- The AI routes and the cron scripts other than bounce intake were not reviewed. Edge time and memory for Path 4 at
  its caps were not measured.
- The numbers 1000 and the admin caps are copied from the current code and may change.

## Owner steps

1. Run `scripts/benchmark-query.ts` against a safe database and record the output privately.
2. Run `EXPLAIN (ANALYZE)` for the jobs filter with the owner's own query access, and decide on any index through
   the normal migration process.
3. Ask for the next path to review (AI routes or cron work) if wanted.
