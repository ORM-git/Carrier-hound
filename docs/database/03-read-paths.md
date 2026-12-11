# 03 Read paths: what each user-facing read actually asks the database

**Captured:** 2026-12-11T03:28:38Z (UTC) from the live database of project `szakevhxhwpeskidvtfs`, Postgres 17.6.

**This page describes production as it was at that moment.** A file in `supabase/migrations` is a claim about production, not evidence for it. If the two disagree, this page and the live catalog win, and the disagreement is logged in `04-drift.md`.

**This is the public copy.** Exact row counts for the users, billing and AI tables are withheld, and the verbatim body of the `jobs_public` view is withheld, because this repository is public. Withheld means withheld, not zero: the counts and the view body exist in the private copy of this document. Everything else here is as captured.



## How these were produced

For each read below I read the call site, wrote the SQL the Supabase client call turns into, and ran
`EXPLAIN (FORMAT JSON)` on the live database. Nothing was executed: no `ANALYZE`, no query run against production
data. The plans are the planner's choice for these shapes, not timings.

Two caveats. The Management API connection runs as `postgres`; PostgREST runs the same SQL as `anon` or
`authenticated` and may use a prepared statement with a cached plan, so the chosen plan can differ in detail. And a
plan without `ANALYZE` can be wrong about reality; where the plan and the live statistics disagree, the statistics
are quoted in 02.


| read path | what serves `jobs` | planner total cost |
| --- | --- | --- |
| 01-guest-feed-list.sql | seq scan on jobs | 223,699 |
| 02-guest-feed-count.sql | jobs_active_country_type_posted_idx | 26,917 |
| 03-signed-in-feed-pool.sql | jobs_active_posted_at_id_idx | 198,731 |
| 04-job-detail.sql | jobs_pkey | 4 |
| 05-radar-chunk.sql | seq scan on jobs | 183,389 |
| 06-admin-job-search.sql | seq scan on jobs | 228,796 |
| 07-subscription-lookup.sql | - | 1 |

## 01-guest-feed-list

**Where:** src/lib/jobs/service.ts buildBaseQuery (guest): jobs_public, visible-source filter, is_active + status active, order posted_at desc nulls last, pool of 1000.

```sql
SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at,
       last_seen_at, posted_at, created_at, status, is_active, category, country, country_code,
       company, salary_text, salary_min, salary_max, currency, salary_period, top_keywords, is_remote
FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 1000;
```

| depth | node | relation | index | cost |
| --- | --- | --- | --- | --- |
| 0 | Limit |  |  | 222,259 |
| 1 | Sort |  |  | 223,699 |
| 2 | Subquery Scan |  |  | 190,609 |
| 3 | Seq Scan | jobs |  | 184,838 |
| 4 | Result |  |  | 0 |
| 4 | Limit |  |  | 1 |
| 5 | Result |  |  | 0 |
| 5 | Sort |  |  | 1 |
| 6 | Seq Scan | subscriptions |  | 1 |
| 4 | Result |  |  | 0 |
| 4 | Limit |  |  | 1 |
| 5 | Result |  |  | 0 |

**Verdict:** a full sequential scan of `jobs` plus a sort. The cause is established, not guessed, in `06-appendix-explain-series.md`: the view is not flattened. `jobs_public` is defined with a `WITH viewer` CTE, and PostgreSQL does not flatten a view whose body contains a `WITH` clause, so the Sort lands above the Subquery Scan and the limit cannot stop the scan early. Marking the CTE `NOT MATERIALIZED` does not help; removing the CTE does. `07-the-view-that-costs-ten-seconds.md` has the three plans side by side, the measured seconds, and the rewrite.

**Note:** the `viewer` subquery inside `jobs_public` is inlined into the plan and appears 6 times, once per masked column. Each copy looks up `subscriptions` for the caller.

## 02-guest-feed-count

**Where:** same query with count: exact, which is what the feed requests on every page load

```sql
SELECT count(*) FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true AND status = 'active';
```

| depth | node | relation | index | cost |
| --- | --- | --- | --- | --- |
| 0 | Aggregate |  |  | 26,917 |
| 1 | Index Only Scan | jobs | jobs_active_country_type_posted_idx | 19,703 |

**Verdict:** served by jobs_active_country_type_posted_idx.

## 03-signed-in-feed-pool

**Where:** src/app/api/jobs/recommended/route.ts: the service-key branch reads jobs directly (targetTable is "jobs" only when hasServiceKey, else "jobs_public"). It sends .eq("status","active") at :335 and .eq("is_active", true) at :338, the visible-source filter, order posted_at desc nulls last then id desc, range 0..999. Both predicates are in the statement, which is what lets the partial index apply.

```sql
SELECT id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type,
       salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at,
       category, country, country_code
FROM jobs
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND status = 'active' AND is_active = true
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 1000;
```

| depth | node | relation | index | cost |
| --- | --- | --- | --- | --- |
| 0 | Limit |  |  | 330 |
| 1 | Index Scan | jobs | jobs_active_posted_at_id_idx | 198,731 |

**Verdict:** served by jobs_active_posted_at_id_idx.

## 04-job-detail

**Where:** src/lib/jobs/service.ts public detail fetch: jobs_public by id

```sql
SELECT id, title, location, category, remote, remote_scope, remote_eligibility, country_code, job_type,
       verified, posted_at, created_at, status, is_active
FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND id = '00000000-0000-0000-0000-000000000000';
```

| depth | node | relation | index | cost |
| --- | --- | --- | --- | --- |
| 0 | Subquery Scan |  |  | 4 |
| 1 | Index Scan | jobs | jobs_pkey | 4 |
| 2 | Result |  |  | 0 |
| 2 | Limit |  |  | 1 |
| 3 | Result |  |  | 0 |
| 3 | Sort |  |  | 1 |
| 4 | Seq Scan | subscriptions |  | 1 |

**Verdict:** served by jobs_pkey.

**Note:** the `viewer` subquery inside `jobs_public` is inlined into the plan and appears 1 times, once per masked column. Each copy looks up `subscriptions` for the caller.

## 05-radar-chunk

**Where:** src/lib/jobs/radarAggregate.ts: 1000-row chunks of jobs_public, no order by

```sql
SELECT id, company, title, location, country_code, remote_scope, remote_eligibility, verified
FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true AND status = 'active'
LIMIT 1000 OFFSET 0;
```

| depth | node | relation | index | cost |
| --- | --- | --- | --- | --- |
| 0 | Limit |  |  | 319 |
| 1 | Subquery Scan |  |  | 183,389 |
| 2 | Seq Scan | jobs |  | 177,617 |
| 3 | Result |  |  | 0 |
| 3 | Limit |  |  | 1 |
| 4 | Result |  |  | 0 |
| 4 | Sort |  |  | 1 |
| 5 | Seq Scan | subscriptions |  | 1 |

**Verdict:** a full sequential scan of `jobs` plus a sort. No index serves this read in this shape. The index that matches this order and predicate exists: `jobs_feed_covering_idx` (985 scans), `jobs_active_match_covering_idx` (3,795 scans), `jobs_company_active_posted_idx` (30,162 scans), `jobs_active_country_type_posted_idx` (844 scans). The planner did not choose it, and this document does not establish why; the candidate explanations are the `source_type` filter, a stale estimate, or the cost model, and telling them apart needs a series of EXPLAINs with one clause removed at a time.

**Note:** the `viewer` subquery inside `jobs_public` is inlined into the plan and appears 1 times, once per masked column. Each copy looks up `subscriptions` for the caller.

## 06-admin-job-search

**Where:** src/lib/admin/adminOps.ts searchJobs: jobs ordered by last_seen_at desc, title/company ilike

```sql
SELECT id, title, company, company_id, source, source_type, source_job_id, location, is_active, status,
       posted_at, last_seen_at, apply_url
FROM jobs
ORDER BY last_seen_at DESC
LIMIT 50;
```

| depth | node | relation | index | cost |
| --- | --- | --- | --- | --- |
| 0 | Limit |  |  | 184,071 |
| 1 | Gather Merge |  |  | 228,796 |
| 2 | Sort |  |  | 184,037 |
| 3 | Seq Scan | jobs |  | 170,144 |

**Verdict:** a full sequential scan of `jobs` plus a sort. The cause is established, not guessed, in `06-appendix-explain-series.md`: nothing in the table can serve the order. There are forty indexes on `jobs` and not one of them includes `last_seen_at`, which is what this read sorts by, so the sort has to see every row. That is a missing index, not a planner choice, and it is the one finding here where a new index is the answer.

## 07-subscription-lookup

**Where:** src/app/api/billing/razorpay/order/route.ts and the jobs_public viewer CTE: latest subscription per user

```sql
SELECT * FROM subscriptions
WHERE user_id = '00000000-0000-0000-0000-000000000000'
ORDER BY created_at DESC
LIMIT 1;
```

| depth | node | relation | index | cost |
| --- | --- | --- | --- | --- |
| 0 | Limit |  |  | 1 |
| 1 | Sort |  |  | 1 |
| 2 | Seq Scan | subscriptions |  | 1 |

**Note:** the `viewer` subquery inside `jobs_public` is inlined into the plan and appears 1 times, once per masked column. Each copy looks up `subscriptions` for the caller.
