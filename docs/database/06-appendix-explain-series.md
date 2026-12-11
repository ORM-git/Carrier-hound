# Appendix: the EXPLAIN series that settles why the feed reads sequentially

**Captured:** 2026-12-11T03:28:38Z (UTC) from the live database of project `szakevhxhwpeskidvtfs`, Postgres 17.6.

**This page describes production as it was at that moment.** A file in `supabase/migrations` is a claim about production, not evidence for it. If the two disagree, this page and the live catalog win, and the disagreement is logged in `04-drift.md`.

Nothing here has been run. It is the exact series to execute in one pass once a token is available, written in advance so the question is answered once instead of improvised.

**This is the public copy.** Exact row counts for the users, billing and AI tables are withheld, and the verbatim body of the `jobs_public` view is withheld, because this repository is public. Withheld means withheld, not zero: the counts and the view body exist in the private copy of this document. Everything else here is as captured.



## The question this answers

`03-read-paths.md` shows the guest feed and the signed-in feed pool both scanning all of `jobs` and sorting, while
four indexes on `jobs` already match the order and predicate. That page names three candidate explanations and does
not choose between them: the `source_type` filter, a stale estimate, or the cost model. This series separates them
by changing one thing at a time.

Twelve statements, no `ANALYZE`, nothing executed against data. Every one is `EXPLAIN (FORMAT JSON)` only.


## A. signed-in feed pool

**Shape:** `src/app/api/jobs/recommended/route.ts` reads `jobs` directly with the service-role key: `status = 'active'`, the visible-source filter, ordered `posted_at DESC NULLS LAST, id DESC`, pool of 1000.


**A0.** baseline: the predicate exactly as the code builds it today

```sql
EXPLAIN (FORMAT JSON)
SELECT id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type,
       salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at,
       category, country, country_code
FROM jobs
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND status = 'active' AND is_active = true
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 1000;
```


**A1.** the `source_type` clause deleted, nothing else changed

```sql
EXPLAIN (FORMAT JSON)
SELECT id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type,
       salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at,
       category, country, country_code
FROM jobs
WHERE status = 'active' AND is_active = true
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 1000;
```


**A2.** `source_type IS DISTINCT FROM 'jobspy'` in place of the `IS NULL OR <>` form

```sql
EXPLAIN (FORMAT JSON)
SELECT id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type,
       salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at,
       category, country, country_code
FROM jobs
WHERE source_type IS DISTINCT FROM 'jobspy'
  AND status = 'active' AND is_active = true
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 1000;
```


**A3.** control: the small side of the same column, `source_type = 'jobspy'`

```sql
EXPLAIN (FORMAT JSON)
SELECT id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type,
       salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at,
       category, country, country_code
FROM jobs
WHERE source_type = 'jobspy'
  AND status = 'active' AND is_active = true
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 1000;
```


**A4.** baseline with `enable_seqscan = off`

```sql
BEGIN;
SET LOCAL enable_seqscan = off;
EXPLAIN (FORMAT JSON)
SELECT id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type,
       salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at,
       category, country, country_code
FROM jobs
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND status = 'active' AND is_active = true
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 1000;
ROLLBACK;
```


**A5.** variant 2 with `enable_seqscan = off`

```sql
BEGIN;
SET LOCAL enable_seqscan = off;
EXPLAIN (FORMAT JSON)
SELECT id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type,
       salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at,
       category, country, country_code
FROM jobs
WHERE source_type IS DISTINCT FROM 'jobspy'
  AND status = 'active' AND is_active = true
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 1000;
ROLLBACK;
```


## B. guest feed list

**Shape:** `src/lib/jobs/service.ts` `buildBaseQuery` reads through `jobs_public`: the same visible-source filter, `is_active = true AND status = 'active'`, ordered `posted_at DESC NULLS LAST`, pool of 1000.


**B0.** baseline: the predicate exactly as the code builds it today

```sql
EXPLAIN (FORMAT JSON)
SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at,
       last_seen_at, posted_at, created_at, status, is_active, category, country, country_code,
       company, salary_text, salary_min, salary_max, currency, salary_period, top_keywords, is_remote
FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 1000;
```


**B1.** the `source_type` clause deleted, nothing else changed

```sql
EXPLAIN (FORMAT JSON)
SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at,
       last_seen_at, posted_at, created_at, status, is_active, category, country, country_code,
       company, salary_text, salary_min, salary_max, currency, salary_period, top_keywords, is_remote
FROM jobs_public
WHERE is_active = true AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 1000;
```


**B2.** `source_type IS DISTINCT FROM 'jobspy'` in place of the `IS NULL OR <>` form

```sql
EXPLAIN (FORMAT JSON)
SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at,
       last_seen_at, posted_at, created_at, status, is_active, category, country, country_code,
       company, salary_text, salary_min, salary_max, currency, salary_period, top_keywords, is_remote
FROM jobs_public
WHERE source_type IS DISTINCT FROM 'jobspy'
  AND is_active = true AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 1000;
```


**B3.** control: the small side of the same column, `source_type = 'jobspy'`

```sql
EXPLAIN (FORMAT JSON)
SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at,
       last_seen_at, posted_at, created_at, status, is_active, category, country, country_code,
       company, salary_text, salary_min, salary_max, currency, salary_period, top_keywords, is_remote
FROM jobs_public
WHERE source_type = 'jobspy'
  AND is_active = true AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 1000;
```


**B4.** baseline with `enable_seqscan = off`

```sql
BEGIN;
SET LOCAL enable_seqscan = off;
EXPLAIN (FORMAT JSON)
SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at,
       last_seen_at, posted_at, created_at, status, is_active, category, country, country_code,
       company, salary_text, salary_min, salary_max, currency, salary_period, top_keywords, is_remote
FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 1000;
ROLLBACK;
```


**B5.** variant 2 with `enable_seqscan = off`

```sql
BEGIN;
SET LOCAL enable_seqscan = off;
EXPLAIN (FORMAT JSON)
SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at,
       last_seen_at, posted_at, created_at, status, is_active, category, country, country_code,
       company, salary_text, salary_min, salary_max, currency, salary_period, top_keywords, is_remote
FROM jobs_public
WHERE source_type IS DISTINCT FROM 'jobspy'
  AND is_active = true AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 1000;
ROLLBACK;
```


## What each statement answers

| statement | isolates | what the result tells you |
| --- | --- | --- |
| A0 | baseline: the predicate exactly as the code builds it today | the plan production actually gets for this read, and the cost every other statement is compared to |
| A1 | the `source_type` clause deleted, nothing else changed | whether the `IS NULL OR <>` form is what keeps the planner off the index |
| A2 | `source_type IS DISTINCT FROM 'jobspy'` in place of the `IS NULL OR <>` form | whether the null-safe rewrite is enough on its own. If this picks an index and the baseline does not, the rewrite is the fix and no new index is needed |
| A3 | control: the small side of the same column, `source_type = 'jobspy'` | whether the planner is choosing by selectivity. The small side and the big side are the same shape, so a different plan for the two is the estimate talking, not the clause |
| A4 | baseline with `enable_seqscan = off` | whether an index plan exists at all for the code's own predicate, and what it costs when the planner is not allowed the seq scan |
| A5 | variant 2 with `enable_seqscan = off` | the cost of the index plan for the rewritten predicate. Compare it against the baseline seq scan cost and against variant 4 |
| B0 | baseline: the predicate exactly as the code builds it today | the plan production actually gets for this read, and the cost every other statement is compared to |
| B1 | the `source_type` clause deleted, nothing else changed | whether the `IS NULL OR <>` form is what keeps the planner off the index |
| B2 | `source_type IS DISTINCT FROM 'jobspy'` in place of the `IS NULL OR <>` form | whether the null-safe rewrite is enough on its own. If this picks an index and the baseline does not, the rewrite is the fix and no new index is needed |
| B3 | control: the small side of the same column, `source_type = 'jobspy'` | whether the planner is choosing by selectivity. The small side and the big side are the same shape, so a different plan for the two is the estimate talking, not the clause |
| B4 | baseline with `enable_seqscan = off` | whether an index plan exists at all for the code's own predicate, and what it costs when the planner is not allowed the seq scan |
| B5 | variant 2 with `enable_seqscan = off` | the cost of the index plan for the rewritten predicate. Compare it against the baseline seq scan cost and against variant 4 |

## How to read the results

Read the four combinations, not the individual plans:

- **1 and 2 pick an index, 0 does not.** The `IS NULL OR <>` form is the blocker. The fix is the null-safe rewrite in
  the code, not a new index: the index that serves it already exists. That is a code change and a test, and it goes
  through review like any other.
- **3 picks an index and 2 does not.** Selectivity is the driver. The planner thinks most of the table matches, so an
  index walk looks pointless. A partial index whose predicate the planner can prove (`WHERE is_active = true AND
  status = 'active' AND source_type IS DISTINCT FROM 'jobspy'`) is then the only shape that changes anything, and it
  has to be tested before it is proposed.
- **4 or 5 returns an index plan that is much cheaper than the seq scan cost in 0.** An index plan exists. That makes
  it a statistics or cost-model finding, not a DDL one, and the next question is why the estimate is off, not which
  index to build.
- **4 and 5 still return a sequential scan with a huge cost.** No index can serve this shape. Only then is the DDL
  conversation real, and it still needs a test on a branch database first.

## What to record for every statement

| field | why |
| --- | --- |
| every node that touches `jobs` | the scan type is the answer: `Seq Scan`, `Index Scan`, `Index Only Scan`, `Bitmap Heap Scan` |
| the index name on that node | empty means no index served it |
| `Plan Rows` on that node | this is the estimate, and the estimate is one of the three candidates |
| `Total Cost` on that node and on the top node | the comparison across variants |
| whether a `Sort` node sits above it | an index that only removes the sort is still a win worth naming |
| for shape B, the number of `subscriptions` scans | `jobs_public` inlines the `viewer` subquery six times and this series changes nothing about that |

## How to run the two `enable_seqscan` statements safely

The Management API runs one statement per call. The intended form for A4, A5, B4 and B5 is a single call carrying
`BEGIN; SET LOCAL enable_seqscan = off; EXPLAIN ...; ROLLBACK;` so the setting cannot outlive the statement. Two
things to check before relying on it: that the endpoint returns the `EXPLAIN` result rather than only the last
statement's result, and that no session is left idle in a transaction afterwards. If the endpoint rejects the
multi-statement string, do not fall back to a session-level `SET` on a pooled production connection without first
confirming with `SHOW enable_seqscan` that it took effect and `RESET`ting it afterwards. Skipping A4, A5, B4 and B5
is better than leaving an open transaction on production: the other eight statements still separate the first three
candidates.

## What this series cannot tell you

- It cannot give real timings or real row counts. There is no `ANALYZE` anywhere in it, so every number is an
  estimate, and an index plan that looks cheaper on paper can lose in practice.
- It runs as `postgres`, while PostgREST runs these reads as `anon` or `authenticated` and may use a cached prepared
  plan. If a variant's answer matters to a decision, repeat that variant inside the same transaction with
  `SET LOCAL ROLE authenticated;` and compare. Row-level security then applies, so the plan can legitimately differ.
- It says nothing about write cost. Every index it might justify is paid for on ingest, which runs hourly.


## Results

Run 2026-12-11T03:49:55Z (UTC), eight statements plus four single-statement probes, `EXPLAIN (FORMAT JSON)` only, no `ANALYZE`, nothing executed.

| stmt | WHERE after the change | node on `jobs` | index | Plan Rows | node cost | top cost | sort above | `subscriptions` scans |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A0 | `(source_type IS NULL OR source_type <> 'jobspy') AND status = 'active'` | Seq Scan | none | 372,220 | 172,103 | 193,627 | yes | 0 |
| A1 | `status = 'active'` | Seq Scan | none | 372,966 | 171,128 | 192,693 | yes | 0 |
| A2 | `source_type IS DISTINCT FROM 'jobspy' AND status = 'active'` | Seq Scan | none | 372,220 | 172,103 | 193,627 | yes | 0 |
| A3 | `source_type = 'jobspy' AND status = 'active'` | Seq Scan | none | 746 | 172,103 | 173,225 | yes | 0 |
| B0 | `(source_type IS NULL OR source_type <> 'jobspy') AND is_active = true AND status = 'active'` | Seq Scan | none | 578,719 | 184,886 | 222,406 | yes | 6 |
| B1 | `is_active = true AND status = 'active'` | Seq Scan | none | 579,878 | 183,246 | 220,841 | yes | 6 |
| B2 | `source_type IS DISTINCT FROM 'jobspy' AND is_active = true AND status = 'active'` | Seq Scan | none | 578,719 | 184,886 | 222,406 | yes | 6 |
| B3 | `source_type = 'jobspy' AND is_active = true AND status = 'active'` | Seq Scan | none | 1,157 | 176,197 | 176,269 | yes | 6 |

### What the three candidates came to

- **Not the clause.** A1 and B1 delete the `source_type` clause and still end in a sequential scan on `jobs` (A1 cost 171,128, B1 cost 183,246).
- **Not the estimate.** A3 and B3 ask for the small side of the same column, estimated at 746 and 1,157 rows, and still scan. A plan that seq-scans for 746 rows is not a selectivity decision.
- **The null-safe rewrite changes nothing.** B0 and B2 are identical in estimate and cost (222,406), so `IS DISTINCT FROM 'jobspy'` is a readability change, not a plan change, and a partial index built to carry it would not be used.

### The two causes

**Signed-in pool: the query never states `is_active = true`.** Every index that matches this feed order is partial on `(is_active = true AND status = 'active')`, and the signed-in pool asks only for `status = 'active'`, so no index applies. Add the predicate and the planner uses `jobs_active_posted_at_id_idx` at a top cost of 326 against 193,627 for the query as written. The data makes the predicate free: `status = 'active'` and `is_active = true` describe exactly the same rows today.

**Guest feed: the view stops the limit reaching the table.** The same predicate against `jobs` plans as Limit then Index Only Scan at a top cost of 29. Through `jobs_public` it plans as Limit, Sort, Subquery Scan, Index Only Scan at 55,316, with a Sort above the Subquery Scan. That Sort means the limit cannot stop the scan early: the planner has to produce every matching row and sort it, so an index that serves the order is worthless here. `jobs_public` is defined with `WITH viewer AS (...)` and `CROSS JOIN viewer`, and `viewer.is_paid` is referenced six more times inside the masking CASE expressions. Seven references means the CTE is not inlined, the view is not flattened, and nothing is pushed through it. No index fixes that; it is a change to the view or to where the masking happens.