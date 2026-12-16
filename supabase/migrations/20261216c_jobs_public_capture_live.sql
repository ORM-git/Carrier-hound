-- Migration: capture the live jobs_public definition as it exists in production
-- Version note: renamed from 20261216a to 20261216c - 20261216a was already taken by
--   20261216a_jobs_scoring_inputs.sql, and 20261216b creates the city columns the view reads.
-- Captured: 2026-12-16, from SELECT pg_get_viewdef('jobs_public'::regclass, true) on production.
-- Why: the live object has diverged from every migration in this tree, so this file makes the
--      repository describe production. It is a no-op on production by construction: the body
--      below is the live definition verbatim, not a tidied version of it.
--
-- TWO DRIFTS ARE CAPTURED HERE, NOT RECONCILED:
--
--   1. PREDICATE. The live WHERE is `jobs.is_active = true`. Every migration in this tree
--      carries `is_active = true OR status = 'active'` - 20261010_lock_paid_jobs_data.sql, and
--      20261203a_jobs_public_signed_in_salary.sql with its rollback block. The live predicate is
--      narrower. Which one is correct is an open decision and this file does not take it.
--
--   2. PAYWALL, the one with money attached. Six columns are gated by a LATERAL over
--      subscriptions computing is_paid: the five salary columns (salary_text, salary_min,
--      salary_max, currency, salary_period) and location. That gate exists only in production
--      and in no prior migration: the newest migration gates the salary columns on an
--      authenticated, non-anonymous viewer instead, and does not gate location at all. It is a
--      paywall, and location is part of it: a non-payer gets the empty string for location
--      (`ELSE ''::text`), which is the deliberate non-payer value, not a placeholder and not a
--      missing value. Nobody tidies this into the auth.uid() form, and nobody un-gates location,
--      without a deliberate decision about what a non-paying reader may see.
--
--   3. CITY COLUMNS. The live view ends with four columns that no migration defines:
--      city, city_source, city_metro, city_status. They are not a display detail: the city
--      filters and the city-alias pool read them. Dropping them would break city filtering
--      outright, not merely change a view.
--
-- PRE-CHECK (owner): SELECT pg_get_viewdef('public.jobs_public'::regclass, true);
-- It should already return exactly the body below.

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
  WHERE jobs.is_active = true;

GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;

COMMIT;

-- ==============================================================================
-- ROLLBACK
-- Restores the definition the repository described before this capture - the rollback block of
-- supabase/migrations/20261203a_jobs_public_signed_in_salary.sql, verbatim. Running it is a
-- deliberate decision about the salary gate (it removes the subscriptions paywall), not a tidy-up.
-- NOTE: manual restore, one autocommit block; the statements below are commented on purpose.
--
-- CREATE OR REPLACE VIEW public.jobs_public AS
-- SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, category, country,
--   country_code, seniority, verified, source_type, first_seen_at, last_seen_at, discovered_at, posted_at,
--   created_at, status, is_active, 'Verified Employer'::text AS company, NULL::text AS salary_text,
--   NULL::text AS description, NULL::text AS apply_url, '{}'::text[] AS skills, role_category,
--   COALESCE(top_keywords, '{}'::text[]) AS top_keywords, COALESCE(is_remote, remote, false) AS is_remote,
--   -- CASE WHEN false keeps each column's exact type (numeric(12,2) etc.), which REPLACE requires
--   CASE WHEN false THEN salary_min END AS salary_min, CASE WHEN false THEN salary_max END AS salary_max,
--   CASE WHEN false THEN currency END AS currency, CASE WHEN false THEN salary_period END AS salary_period,
--   -- The four city columns are carried so this restore can run at all: CREATE OR REPLACE
--   -- VIEW cannot drop columns, and the live view has these after salary_period.
--   city, city_source, city_metro, city_status
-- FROM public.jobs
-- WHERE is_active = true OR status = 'active';
-- GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;
-- COMMIT;
