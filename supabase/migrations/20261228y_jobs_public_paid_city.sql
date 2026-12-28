-- Row 296. Apply and verify this gate before enabling either city writer.
-- Keep the existing paid predicate, column order, active-row filter and grants.
BEGIN;

-- 20261225g appends two public experience columns to the 20261216c layout.
-- Preserve them when present. Only the two fixed projections below are possible.
DO $migration$
DECLARE
  experience_columns text := '';
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.jobs_public'::regclass
      AND attname = 'experience_years_min' AND NOT attisdropped
  ) THEN
    experience_columns := ', jobs.experience_years_min, jobs.experience_years_max';
  END IF;

  EXECUTE format($view$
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
    CASE WHEN viewer.is_paid THEN jobs.city ELSE NULL::text END AS city,
    CASE WHEN viewer.is_paid THEN jobs.city_source ELSE NULL::text END AS city_source,
    CASE WHEN viewer.is_paid THEN jobs.city_metro ELSE NULL::text END AS city_metro,
    CASE WHEN viewer.is_paid THEN jobs.city_status ELSE NULL::text END AS city_status%s
   FROM public.jobs
     CROSS JOIN LATERAL ( SELECT COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text OR COALESCE(( SELECT s.status = 'in_grace_period'::text AND s.grace_period_end > now() OR (s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND (s.current_period_end IS NULL OR s.current_period_end > now())
                   FROM public.subscriptions s
                  WHERE s.user_id = (( SELECT auth.uid() AS uid))
                  ORDER BY s.created_at DESC
                 LIMIT 1), false) AS is_paid) viewer
  WHERE jobs.is_active = true;
$view$, experience_columns);
END
$migration$;

GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;
COMMIT;

-- ROLLBACK
-- NOTE: Restoring the previous view would expose populated cities. Disable both
-- writers and retain the masks when manually restoring the preceding projection.
