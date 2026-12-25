-- Migration: 20261226b_jobs_public_seniority_level.sql
-- Purpose:   Add public.jobs.seniority_level to the no-service-key view, so a level read that goes through
--            jobs_public stops answering 42703.
--
--            WHY: the Level facet now OR-s `seniority_level.eq.<level>` beside the title keywords, and the pool selects
--            that column (src/lib/jobs/poolSelect.ts, BASE_COLUMNS and PUBLIC_COLUMNS). A deployment with no service key
--            reads public.jobs_public instead of public.jobs (`targetTable = hasServiceKey ? "jobs" : "jobs_public"`),
--            and the view does not carry the column. Production always has the key, which is exactly why this would
--            hide until an environment without one - a preview, a local, a fixture replay - took a level read.
--
--            The body below is the definition captured from production in 20261216c_jobs_public_capture_live.sql,
--            unchanged except for the appended column. `CREATE OR REPLACE VIEW` can only add columns at the end, which
--            is where this one goes, so every existing consumer keeps its column order. The drifts that file documents -
--            the `is_active = true` predicate, the subscriptions paywall over six columns, the four city columns - are
--            left exactly as captured: this file adds a column, it does not tidy anything.
--
--            NOT IN THIS FILE, and worth naming: public.jobs_public still lacks experience_years_min /
--            experience_years_max, which the same pool select reads. That gap predates this change (the years pair is
--            created by no migration in this repo, as 20261226a notes) and is a separate drift.
--
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261226b_jobs_public_seniority_level
-- Rollback:  re-apply the view body from 20261216c_jobs_public_capture_live.sql (the appended column is the only
--            difference).
-- ============================================================================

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
