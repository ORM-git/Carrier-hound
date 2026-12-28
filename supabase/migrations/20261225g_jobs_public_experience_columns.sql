-- 20261225g_jobs_public_experience_columns.sql
-- Adds experience_years_min and experience_years_max to public.jobs_public.
-- Applied to production 2026-12-25T16:15:45Z with CREATE OR REPLACE VIEW; verified by catalog read.
-- Generated from the live pg_get_viewdef at 16:12:46Z, with two columns appended before the FROM
-- clause and nothing else changed. No CASE arm: years are not paywalled, the view's masked
-- fields are location, salary_text, salary_min, salary_max, currency and salary_period only.
-- Rollback: re-apply supabase/migrations/20261216c_jobs_public_capture_live.sql (the previous definition, verbatim).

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
    jobs.experience_years_min,
    jobs.experience_years_max
   FROM jobs
     CROSS JOIN LATERAL ( SELECT COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text OR COALESCE(( SELECT s.status = 'in_grace_period'::text AND s.grace_period_end > now() OR (s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND (s.current_period_end IS NULL OR s.current_period_end > now())
                   FROM subscriptions s
                  WHERE s.user_id = (( SELECT auth.uid() AS uid))
                  ORDER BY s.created_at DESC
                 LIMIT 1), false) AS is_paid) viewer
  WHERE jobs.is_active = true
;

-- The chain's other definitions of this view all carry this grant (20261001, 20261010, 20261116d, 20261203a,
-- 20261216c). CREATE OR REPLACE VIEW keeps the grants on an object that already exists, so production is
-- unaffected either way - but a database built from the migrations would end with a view anon and authenticated
-- cannot read, and the whole reader surface goes through this view.
GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;
