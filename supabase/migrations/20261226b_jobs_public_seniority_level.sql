-- Migration: 20261226b_jobs_public_seniority_level.sql
-- Purpose:   Add public.jobs.seniority_level to the no-service-key view, so a level read that goes through
--            jobs_public stops answering 42703.
--
--            APPLY ORDER: run 20261226a_jobs_seniority_level.sql FIRST. This file appends `jobs.seniority_level` to the
--            view, and that column is what 20261226a creates. On a fresh database this file run first fails with
--            "column jobs.seniority_level does not exist"; on production it would append a column that is already there.
--
--            WHY: the Level facet now OR-s `seniority_level.eq.<level>` beside the title keywords, and the pool selects
--            that column (src/lib/jobs/poolSelect.ts, BASE_COLUMNS and PUBLIC_COLUMNS). A deployment with no service key
--            reads public.jobs_public instead of public.jobs (`targetTable = hasServiceKey ? "jobs" : "jobs_public"`),
--            and the view does not carry the column. Production always has the key, which is exactly why this would hide
--            until an environment without one - a preview, a local, a fixture replay - took a level read.
--
--            GUARDED, because this lane cannot read production (26 Dec 2026, review): the body below is the definition
--            captured on 2026-12-16 in 20261216c_jobs_public_capture_live.sql, and it is the only version of that view
--            anyone in this lane has. `CREATE OR REPLACE VIEW` does not warn when the live object has moved on - it
--            replaces it with whatever it is given. So before replacing anything, the block below reads the live
--            definition, normalises whitespace, removes the column this file appends (so a second run is a no-op) and
--            compares it with the captured text. Equal: proceed. Different: RAISE, with both definitions printed, and
--            nothing replaced. A drift becomes a person reading two texts, never a quiet overwrite.
--
--            The drifts the captured file documents - the `is_active = true` predicate, the subscriptions paywall over
--            six columns, the four city columns - are reproduced exactly as captured. This file adds a column; it does
--            not tidy anything.
--
--            NOT IN THIS FILE: public.jobs_public still lacks experience_years_min / experience_years_max, which the same
--            pool select reads. That gap predates this change (the years pair is created by no migration in this repo,
--            as 20261226a notes) and is a separate drift.
--
-- WHO RUNS IT, AND WHEN: the owner, in the Supabase SQL editor, after 20261226a, then
--            `node scripts/record-migration.cjs 20261226b_jobs_public_seniority_level`.
-- Rollback:  re-apply the view body from 20261216c_jobs_public_capture_live.sql (the appended column is the only
--            difference).
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';

DO $guard$
DECLARE
  captured text := $viewdef$SELECT jobs.id,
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
        END AS salary_period,
    jobs.city,
    jobs.city_source,
    jobs.city_metro,
    jobs.city_status
   FROM jobs
     CROSS JOIN LATERAL ( SELECT COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text OR COALESCE(( SELECT s.status = 'in_grace_period'::text AND s.grace_period_end > now() OR (s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND (s.current_period_end IS NULL OR s.current_period_end > now())
                   FROM subscriptions s
                  WHERE s.user_id = (( SELECT auth.uid() AS uid))
                  ORDER BY s.created_at DESC
                 LIMIT 1), false) AS is_paid) viewer
  WHERE jobs.is_active = true$viewdef$;
  live text;
  live_body text;
BEGIN
  IF to_regclass('public.jobs_public') IS NULL THEN
    RAISE NOTICE 'public.jobs_public does not exist in this database: creating it from the captured definition';
    RETURN;
  END IF;
  live := pg_get_viewdef('public.jobs_public'::regclass, true);
  -- A re-run: this file's own column is in the live definition and is not in the captured text.
  live_body := regexp_replace(live, '\s*,\s*jobs\.seniority_level', '', 'g');
  -- Whitespace removed entirely, not collapsed: the captured text was written into a migration file and reindented,
  -- so indentation is noise. What must match is the token stream - every column, every expression, the predicate.
  -- Whitespace AND the trailing semicolon removed: pg_get_viewdef returns the body without one and the file carries
  -- none, but a re-created object can differ by exactly that character. Verified against a re-created view: the token
  -- streams are identical apart from it.
  IF regexp_replace(live_body, '[\s;]+', '', 'g') <> regexp_replace(captured, '[\s;]+', '', 'g') THEN
    RAISE EXCEPTION E'public.jobs_public has drifted from the definition captured on 2026-12-16; refusing to replace it.\nLIVE:\n%\nCAPTURED:\n%', live, captured;
  END IF;
  RAISE NOTICE 'public.jobs_public matches the captured definition: appending jobs.seniority_level';
END
$guard$;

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
        END AS salary_period,
    jobs.city,
    jobs.city_source,
    jobs.city_metro,
    jobs.city_status,
    jobs.seniority_level
   FROM jobs
     CROSS JOIN LATERAL ( SELECT COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text OR COALESCE(( SELECT s.status = 'in_grace_period'::text AND s.grace_period_end > now() OR (s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND (s.current_period_end IS NULL OR s.current_period_end > now())
                   FROM subscriptions s
                  WHERE s.user_id = (( SELECT auth.uid() AS uid))
                  ORDER BY s.created_at DESC
                 LIMIT 1), false) AS is_paid) viewer
  WHERE jobs.is_active = true;

GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;

COMMIT;
