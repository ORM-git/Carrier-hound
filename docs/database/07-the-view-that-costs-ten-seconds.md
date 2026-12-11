# The view that costs ten seconds: jobs_public

**Captured:** 2026-12-11T03:28:38Z (UTC) from the live database of project `szakevhxhwpeskidvtfs`, Postgres 17.6.

**This page describes production as it was at that moment.** A file in `supabase/migrations` is a claim about production, not evidence for it. If the two disagree, this page and the live catalog win, and the disagreement is logged in `04-drift.md`.

This page is about one object. It is the slowest thing in the feed and the most dangerous thing in the repo, and the two facts have the same root.

**This is the public copy.** Exact row counts for the users, billing and AI tables are withheld, and the verbatim body of the `jobs_public` view is withheld, because this repository is public. Withheld means withheld, not zero: the counts and the view body exist in the private copy of this document. Everything else here is as captured.



## What the guest feed asks for

An anonymous request reads the feed through `jobs_public`, ordered by `posted_at DESC NULLS LAST` with a pool of
1000. That read is the guest experience of the product, and on this database it takes ten to seventeen seconds.


## Why it costs ten seconds

`jobs_public` is a plain view: `relkind = 'v'`, `reloptions` is null, so it is neither `security_barrier` nor
`security_invoker`, and its owner is `postgres`. It is not the view's predicate that stops the planner. It is that
the view is never flattened, because its body is a `WITH` query. Three plans, same masking, same predicate, same
data, only the shape of the paid check changed:


| body | plan nodes | top cost | sort above the scan |
| --- | --- | --- | --- |
| with the CTE, as the view is written | Limit then Sort then Subquery Scan then Index Only Scan | 67,630 | yes |
| CTE marked NOT MATERIALIZED | Limit then Sort then Subquery Scan then Index Only Scan | 67,630 | yes |
| no CTE, paid check as a scalar subselect | Limit then Index Only Scan | 82 | no |

Marking the CTE `NOT MATERIALIZED` changes nothing: PostgreSQL does not flatten a view whose body contains a `WITH` clause, materialized or not. Removing the CTE, with the paid check written as a scalar subselect or a `LATERAL`, flattens the view and the planner then walks the feed index in order and stops at 1000 rows.

## Measured on production, `EXPLAIN ANALYZE` with `BUFFERS`

| statement | plan | rows scanned | execution | buffers read |
| --- | --- | --- | --- | --- |
| signed-in pool (route, service key) | Index Scan on jobs_active_posted_at_id_idx | 1,000 | 466 ms | 1,402 |
| guest feed (browser branch, jobs_public) | Seq Scan | 631,789 | 10,585 ms | 552,620 |
| guest feed with is_active added (PR #1684) | Seq Scan | 631,767 | 17,488 ms | 580,567 |

The signed-in pool is the first row: it sends `is_active = true`, so its partial index applies and it is done in under half a second. The guest feed is the second row. The third row is the conjunct that a fix was written to add: it changes the plan not at all, because the conjunct was never the problem.

## What the repo says instead, and why that matters more than the latency

The checked-in definition and production disagree in three ways, and production is the correct one:

1. **The predicate.** Production: `WHERE jobs.is_active = true`. Repo (`supabase/schema.generated.sql`, and
   `supabase/migrations/20261203a_jobs_public_signed_in_salary.sql`): `WHERE is_active = true OR status =
   'active'`. Production has no `OR`, so every explanation of the latency built on that `OR` was reasoning about a
   view that does not exist.
2. **What decides the masking.** Production asks `subscriptions` whether the caller is paying, treating active,
   trialing and in-grace-period subscriptions with an unexpired period end as paid. The repo asks whether the
   caller is signed in (`auth.uid() IS NOT NULL AND auth.jwt()->>'is_anonymous' IS DISTINCT FROM 'true'`). Those
   are different questions with different answers for every free account.
3. **Location.** Production masks `location` behind the paid check. The repo passes `location` through. Applying
   the repo file would hand every guest the location of every job, which production currently withholds.

So: the repo file is the dangerous one. Anyone who reads it as the description of the guest surface will conclude
that location is public, that a free signed-in account sees salaries, and that the row filter is an `OR`. All three
are wrong against the live database.

The ledger does not explain the change. `public.schema_migrations` has 17 rows, `20261203a` is not among them, and
no row records a `jobs_public` change at all. The view was changed outside the ledger, and the file that claims to
describe it was never updated.


## Guest and signed-in see the same rows today

Set comparison, not counts: `EXCEPT` in both directions returns
0 rows the signed-in query returns and the view does not, and 0 the
other way, with 632,755 rows in the view and 632,755 in the route. So the two paths
see the same rows, and what differs is columns: the view hardcodes `company` to `Verified Employer`, nulls
`description` and `apply_url`, empties `skills`, and masks `location` and the salary columns for anyone who is not
paying.

One fact that matters before anyone points guests at `jobs` directly: `jobs` has row-level security enabled with a
single policy for `service_role` and `relforcerowsecurity = false`, and `jobs_public` is owned by `postgres`. A
guest reading the view is therefore not constrained by row-level security on `jobs` at all; the view's own `WHERE`
is the only row filter, and the masking in its select list is the only column filter. Moving guests to `jobs` would
mean granting `anon` a policy on `jobs`, which would expose exactly the columns the view exists to hide.


## The rewrite, in the order it has to happen

Three blocks, each runnable on its own. The view is created alongside the existing one as `jobs_public_v2`, never as
a replacement, and nothing is swapped until the verify block comes back clean.

### 1. Pre-check, read-only

```sql
SELECT pg_get_viewdef('public.jobs_public'::regclass, true);

SELECT
 (SELECT count(*) FROM (
    SELECT id FROM jobs WHERE is_active AND status='active' AND (source_type IS NULL OR source_type<>'jobspy')
    EXCEPT SELECT id FROM jobs_public WHERE status='active' AND (source_type IS NULL OR source_type<>'jobspy')) a) AS in_route_not_in_view,
 (SELECT count(*) FROM (
    SELECT id FROM jobs_public WHERE status='active' AND (source_type IS NULL OR source_type<>'jobspy')
    EXCEPT SELECT id FROM jobs WHERE is_active AND status='active' AND (source_type IS NULL OR source_type<>'jobspy')) b) AS in_view_not_in_route,
 (SELECT count(*) FROM jobs_public) AS view_rows,
 (SELECT count(*) FROM jobs WHERE is_active AND status='active') AS route_rows;
```

### 2. Apply: the new view, same predicate, same masking

```sql
BEGIN;

CREATE VIEW public.jobs_public_v2 AS
SELECT
  jobs.id, jobs.title,
  CASE WHEN viewer.is_paid THEN jobs.location ELSE ''::text END AS location,
  jobs.remote, jobs.remote_scope, jobs.remote_eligibility, jobs.job_type, jobs.category,
  jobs.country, jobs.country_code, jobs.seniority, jobs.verified, jobs.source_type,
  jobs.first_seen_at, jobs.last_seen_at, jobs.discovered_at, jobs.posted_at, jobs.created_at,
  jobs.status, jobs.is_active,
  'Verified Employer'::text AS company,
  CASE WHEN viewer.is_paid THEN jobs.salary_text ELSE NULL::text END AS salary_text,
  NULL::text AS description,
  NULL::text AS apply_url,
  '{}'::text[] AS skills,
  jobs.role_category,
  COALESCE(jobs.top_keywords, '{}'::text[]) AS top_keywords,
  COALESCE(jobs.is_remote, jobs.remote, false) AS is_remote,
  CASE WHEN viewer.is_paid THEN jobs.salary_min ELSE NULL::numeric END AS salary_min,
  CASE WHEN viewer.is_paid THEN jobs.salary_max ELSE NULL::numeric END AS salary_max,
  CASE WHEN viewer.is_paid THEN jobs.currency ELSE NULL::text END AS currency,
  CASE WHEN viewer.is_paid THEN jobs.salary_period ELSE NULL::text END AS salary_period
FROM public.jobs
CROSS JOIN LATERAL (
  SELECT COALESCE(
    (SELECT auth.role()) = 'service_role'
    OR COALESCE((
      SELECT (s.status = 'in_grace_period' AND s.grace_period_end > now())
          OR ((s.status = ANY (ARRAY['active','trialing']))
              AND (s.current_period_end IS NULL OR s.current_period_end > now()))
      FROM public.subscriptions s
      WHERE s.user_id = (SELECT auth.uid())
      ORDER BY s.created_at DESC
      LIMIT 1), false)
  ) AS is_paid
) viewer
WHERE jobs.is_active = true;

COMMENT ON VIEW public.jobs_public_v2 IS
  'Candidate replacement for jobs_public: same predicate and masking, paid check as a LATERAL scalar instead of a CTE so the planner can flatten it. Not in use until swapped.';

COMMIT;
```

### 3. Verify: four zeros, equal counts, and a plan with no sort

```sql
SELECT 'unpaid v1 minus v2' AS check, count(*) FROM (
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public EXCEPT ALL
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public_v2) d
UNION ALL
SELECT 'unpaid v2 minus v1', count(*) FROM (
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public_v2 EXCEPT ALL
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public) d;

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub','<PAID_USER_UUID>','role','authenticated')::text, true);
SELECT 'paid v1 minus v2' AS check, count(*) FROM (
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public EXCEPT ALL
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public_v2) d
UNION ALL
SELECT 'paid v2 minus v1', count(*) FROM (
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public_v2 EXCEPT ALL
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public) d;
COMMIT;
```

`EXCEPT ALL`, not `EXCEPT`, so a duplicated row fails the check too. Any nonzero result means the rewrite changed
what a caller sees, and the correct response is to stop rather than to adjust the comparison.

## What a swap has to preserve

The masking is the security boundary, not a formatting choice. Whatever replaces `jobs_public` must keep: the
`is_active = true` row filter, `company` fixed at `Verified Employer`, `description`, `apply_url` and `skills`
withheld, and `location` plus the five salary columns gated on the paid check with the same subscription test.
Row-level security on `jobs` does not cover the view, so there is no second line of defence behind this one.
