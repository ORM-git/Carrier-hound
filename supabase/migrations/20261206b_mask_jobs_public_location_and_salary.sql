-- Migration: record the live jobs_public definition - location and salary masked unless paid
-- Date: 2026-12-06 (applied to production that day; committed to the repository on 2026-12-11)
--
-- Why this file exists: the change below was applied to production on 2026-12-06 and never
-- committed. The repository therefore still carried the 2026-12-03 definition (20261203a), which
-- returns location unmasked and gates salary on "signed in" rather than "paid". Replaying the
-- repository on a fresh database produces a view that exposes job locations to guests. This file
-- records what production actually runs, reproduced verbatim from
-- pg_get_viewdef('public.jobs_public'::regclass, true) on 2026-12-11T04:41:14Z.
--
-- Product decision: the owner asked on 2026-12-06 for location and salary to be masked at the
-- database view for guests and signed-in Free users, with Pro and the server seeing real values,
-- and declined a restoration of Free-tier salary. This supersedes the 2026-12-03 salary gate in
-- 20261203a. Do not gate salary back to "signed in".
--
-- Measured against production on 2026-12-11 with this definition in place:
--   anonymous              location empty on all 635,090 rows, all five salary columns NULL
--   signed-in, no plan     identical: location empty, all five salary columns NULL
--   signed-in, active plan location present on all 635,095 rows, salary_text on 112,015 of them
--
-- Predicate note: this definition filters on is_active = true only. On 2026-12-11 that matched the
-- same 635,101 rows as "is_active = true OR status = 'active'" (zero rows differ), so the predicate
-- change from 20261203a changes no output today.
--
-- No DDL beyond CREATE OR REPLACE VIEW. Preserves view owner, grants and column order. NEVER DROP VIEW.

BEGIN;

CREATE OR REPLACE VIEW public.jobs_public AS
WITH viewer AS (
         SELECT COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text OR COALESCE(( SELECT s.status = 'in_grace_period'::text AND s.grace_period_end > now() OR (s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND (s.current_period_end IS NULL OR s.current_period_end > now())
                   FROM subscriptions s
                  WHERE s.user_id = (( SELECT auth.uid() AS uid))
                  ORDER BY s.created_at DESC
                 LIMIT 1), false) AS is_paid
        )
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
     CROSS JOIN viewer
  WHERE jobs.is_active = true;

GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;

COMMIT;
