# Hot-path complexity review (Backend sheet row: Big-O Hot-path Review)

Status: a code-reading review of the job listing and match ranking path in `src/lib/jobs/service.ts` (Paths 1-3),
plus the admin and cron paths below (Paths 4-10). It changes no application code. Nothing here was measured, so no
timing claim is made. The row stays PARTIAL: the AI routes (`src/app/api/ai/route.ts`, `src/app/api/ai/stream/route.ts`)
and the other cron scripts are not reviewed, and no live `EXPLAIN` was run.

Existing measurement tools (not complexity analysis): `scripts/benchmark-query.ts` times a 500-row and a 100-row
jobs query, `scripts/k6-smoke.js` and `scripts/loadtest/cm-load.js` send read-only load to public pages and
`/api/stats`, and `docs/slo.md` and `docs/capacity-headroom.md` hold the targets and reporting.

## Path 1: match-sorted job search (`getLiveJobs`, `sortBy: "match"` with a candidate)

Let P be the candidate pool (fixed at 250 rows by `.range(0, 249)`), and T the number of relevance terms (at most 10,
from `.slice(0, 10)` in `extractCandidateRelevanceTerms`).

| Step | Cost | Bounded by |
| --- | --- | --- |
| Database query for the pool (ilike filters, order by `posted_at`) | One round trip. Cost depends on the database plan and indexes, not visible here | `.range(0, 249)` |
| Score each pool row (`computeFitDiagnostics` in `src/lib/matcher/scoring.ts`) | P calls. The cost of one call was not analyzed here, so the total is P times that unmeasured cost | P is capped at 250 |
| Sort by score then recency | O(P log P) | P is capped at 250 |
| Cap jobs per company (`capJobsPerCompany` in `src/lib/jobs/capping.ts`) | O(P), one pass with a map | P is capped at 250 |
| Slice for the requested page | O(page size) | the page size |

Reading: the in-process work is bounded by the 250-row pool, so it does not grow with the size of the jobs table.
The part that can grow is the database query: `title ilike '%term%'` filters cannot use a normal b-tree index, and
the number of OR terms follows the candidate's terms, which are capped at 10.
Whether an index or a trigram index exists and is used is a database fact, not shown in this review (owner to
confirm with a query plan, see below).

## Path 2: full active pool (`getAllActiveJobs` / `loadAllActiveJobs`)

- Fetches a count, then up to 3 chunks of 1000 rows in parallel (`Math.min(..., 3)`), so memory and transfer are
  capped at about 3000 rows. Mapping each row is O(rows).
- If active jobs exceed 3000, the extra rows are not loaded. That is a coverage limit, not a time limit.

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

1. Path 1 scores 250 rows on every match-sorted request. A cache for repeated identical candidates would cut that
   work, but it would be a behavior change and is a separate decision.
2. The OR of `ilike` terms is the likely database cost. Check with `EXPLAIN (ANALYZE)` on a copy or the owner's
   database before adding any index (owner step, no change made here).
3. `loadAllActiveJobs` makes 1 + up to 3 queries per call. Whether callers cache it is not covered here.

## What stays unproven

- Any real timing, query plan or index use. The benchmark and k6 tools measure speed but were not run for this doc.
- The AI routes and the cron scripts other than bounce intake were not reviewed. Edge time and memory for Path 4 at
  its caps were not measured.
- The numbers 250, 3000 and 1000 are copied from the current code and may change.

## Owner steps

1. Run `scripts/benchmark-query.ts` against a safe database and record the output privately.
2. Run `EXPLAIN (ANALYZE)` for the jobs filter with the owner's own query access, and decide on any index through
   the normal migration process.
3. Ask for the next path to review (AI routes or cron work) if wanted.
