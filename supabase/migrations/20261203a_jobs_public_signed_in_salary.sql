-- ==============================================================================
-- Migration: jobs_public serves salary to signed-in users only (row 9, #1037 finding F4)
-- Date: 2026-12-03
-- Policy: owner 24 Nov salary decision (signed-in Free and Pro see salary when present,
--         "Not disclosed" when absent; guests masked). Owner chose a view change on 3 Dec.
--
-- Why: jobs_public hard-coded NULL salary_text, so signed-in Free users reading the view
-- (client fallbacks, globe drawer, search without a service key) saw "Not disclosed" for jobs
-- that have a salary.
--
-- What changes: salary_text is returned only when the request carries a real (non-anonymous)
-- signed-in JWT; salary_min, salary_max, currency, salary_period are appended with the same gate.
-- Requests with the anon key alone (guests) still get NULL in every salary column.
-- Nothing else changes: company, description, apply_url, skills stay masked constants.
--
-- PRE-CHECK (owner, before running): SELECT pg_get_viewdef('public.jobs_public'::regclass, true);
-- must list exactly the columns below up to is_remote, in this order. If production differs,
-- stop: CREATE OR REPLACE VIEW would fail (it cannot reorder or drop columns) and nothing changes.
-- Preserves view owner, grants, and column order. NEVER DROP VIEW.
-- ==============================================================================

BEGIN;

CREATE OR REPLACE VIEW public.jobs_public AS
SELECT
  id,
  title,
  location,
  remote,
  remote_scope,
  remote_eligibility,
  job_type,
  category,
  country,
  country_code,
  seniority,
  verified,
  source_type,
  first_seen_at,
  last_seen_at,
  discovered_at,
  posted_at,
  created_at,
  status,
  is_active,
  -- Locked fields: Strictly masked from anon and authenticated non-Pro users
  'Verified Employer'::text AS company,
  -- Salary: signed-in users only. (select ...) is evaluated once per query, not per row.
  CASE WHEN (SELECT auth.uid()) IS NOT NULL AND (SELECT auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
       THEN salary_text END::text AS salary_text,
  NULL::text AS description,
  NULL::text AS apply_url,
  '{}'::text[] AS skills,
  -- Appended Phase 3 high-volume fields (non-breaking column order)
  role_category,
  COALESCE(top_keywords, '{}'::text[]) AS top_keywords,
  COALESCE(is_remote, remote, false) AS is_remote,
  -- Appended 2026-12-03: structured salary, same signed-in gate as salary_text
  CASE WHEN (SELECT auth.uid()) IS NOT NULL AND (SELECT auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
       THEN salary_min END AS salary_min,
  CASE WHEN (SELECT auth.uid()) IS NOT NULL AND (SELECT auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
       THEN salary_max END AS salary_max,
  CASE WHEN (SELECT auth.uid()) IS NOT NULL AND (SELECT auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
       THEN currency END AS currency,
  CASE WHEN (SELECT auth.uid()) IS NOT NULL AND (SELECT auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
       THEN salary_period END AS salary_period
FROM public.jobs
WHERE is_active = true OR status = 'active';

GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;

COMMIT;

-- ==============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
-- CREATE OR REPLACE VIEW cannot drop the four appended columns, so the rollback keeps them
-- and returns NULL in all five salary columns (the previous behavior for every caller):
--
-- BEGIN;
-- CREATE OR REPLACE VIEW public.jobs_public AS
-- SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, category, country,
--   country_code, seniority, verified, source_type, first_seen_at, last_seen_at, discovered_at, posted_at,
--   created_at, status, is_active, 'Verified Employer'::text AS company, NULL::text AS salary_text,
--   NULL::text AS description, NULL::text AS apply_url, '{}'::text[] AS skills, role_category,
--   COALESCE(top_keywords, '{}'::text[]) AS top_keywords, COALESCE(is_remote, remote, false) AS is_remote,
--   -- CASE WHEN false keeps each column's exact type (numeric(12,2) etc.), which REPLACE requires
--   CASE WHEN false THEN salary_min END AS salary_min, CASE WHEN false THEN salary_max END AS salary_max,
--   CASE WHEN false THEN currency END AS currency, CASE WHEN false THEN salary_period END AS salary_period
-- FROM public.jobs
-- WHERE is_active = true OR status = 'active';
-- GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;
-- COMMIT;
-- ==============================================================================
