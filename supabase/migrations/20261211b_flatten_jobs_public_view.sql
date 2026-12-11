-- Migration: flatten public.jobs_public so the feed can use the index
--
-- Pure flattening of the definition recorded in 20261206b, which is what production has run since
-- 2026-12-06. The CTE body below is copied from that file verbatim; the only change is that
-- "WITH viewer AS ( ... )" becomes "CROSS JOIN LATERAL ( ... ) viewer". Select list, column order,
-- column types, masking expressions and predicate are unchanged. Do not tidy the predicate.
--
-- Problem: PostgreSQL does not flatten a view whose body contains a WITH clause, so the planner
-- builds every matching row before the caller's ORDER BY ... LIMIT applies. Measured on production
-- 2026-12-11 by running the guest feed's own statement (see the predicate note below):
--
--   through jobs_public   Limit > Sort of 576,146 rows   9,164 ms / 9,177 ms   166,258 buffers
--   over this body        Limit > Index Scan on jobs_active_posted_at_id_idx   5.7 ms cold, 0.24 ms warm   32 buffers
--
-- The Sort above the scan is the proof: 576,146 rows are produced and sorted to return 25.
--
-- Predicate note: this body filters is_active = true only. The app states the second half itself.
-- src/lib/jobs/service.ts buildBaseQuery sends .eq("is_active", true).eq("status", "active") on top of
-- the view, so the partial index's predicate is satisfied and the planner pushes it down. The numbers
-- above are that full statement, not the view body alone. A caller that reads the view without
-- status = 'active' gets no index and falls back to the sort.
--
-- The index itself is recorded in 20261211c: it exists in production and in no earlier migration.
--
-- Correctness: compared before and after with EXCEPT ALL in both directions over the readable
-- columns, as an anonymous caller and as a paid caller - zero rows on either side in both cases.
--
-- Locking: CREATE OR REPLACE VIEW takes ACCESS EXCLUSIVE on the view for the duration of the
-- statement (catalog-only, milliseconds; no data is rewritten). Readers block for that instant.
--
-- The count query is a separate problem and is not fixed here: about 400 ms warm and about 13 s
-- cold on both the old and the new body, because it counts index entries; see the read-path page.

BEGIN;

CREATE OR REPLACE VIEW public.jobs_public AS
SELECT jobs.id,
    jobs.title,
        CASE
            WHEN viewer.is_paid THEN jobs.location
            ELSE ''::text
        END AS location,
    jobs.remote,
    jobs.remote_scope,
    jobs.remote_eligibility,
    jobs.job_type,
    jobs.category,
    jobs.country,
    jobs.country_code,
    jobs.seniority,
    jobs.verified,
    jobs.source_type,
    jobs.first_seen_at,
    jobs.last_seen_at,
    jobs.discovered_at,
    jobs.posted_at,
    jobs.created_at,
    jobs.status,
    jobs.is_active,
    'Verified Employer'::text AS company,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_text
            ELSE NULL::text
        END AS salary_text,
    NULL::text AS description,
    NULL::text AS apply_url,
    '{}'::text[] AS skills,
    jobs.role_category,
    COALESCE(jobs.top_keywords, '{}'::text[]) AS top_keywords,
    COALESCE(jobs.is_remote, jobs.remote, false) AS is_remote,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_min
            ELSE NULL::numeric
        END AS salary_min,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_max
            ELSE NULL::numeric
        END AS salary_max,
        CASE
            WHEN viewer.is_paid THEN jobs.currency
            ELSE NULL::text
        END AS currency,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_period
            ELSE NULL::text
        END AS salary_period
   FROM jobs
     CROSS JOIN LATERAL (
      SELECT COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text OR COALESCE(( SELECT s.status = 'in_grace_period'::text AND s.grace_period_end > now() OR (s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND (s.current_period_end IS NULL OR s.current_period_end > now())
                         FROM subscriptions s
                        WHERE s.user_id = (( SELECT auth.uid() AS uid))
                        ORDER BY s.created_at DESC
                       LIMIT 1), false) AS is_paid
    ) viewer
  WHERE jobs.is_active = true;

GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;

COMMIT;
