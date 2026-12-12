-- ==============================================================================
-- Migration: a resolved city on jobs, with the field it came from, its metro and its status
-- Date: 2026-12-12
--
-- Why: place lives only in the free-text `location` today and is resolved at read time by
-- src/lib/geo/cities.ts. Measured live 12 Dec: a Gurgaon search returns 444 India rows and Gurugram
-- 1,459, no row carries both spellings, and the Radar reports one combined Delhi NCR figure.
--
-- What this adds to public.jobs:
--   city         the resolved city id ("gurugram", "bengaluru", "mumbai", ...)
--   city_source  which field produced it: 'location' | 'title' | 'description'. NULL = unresolved.
--   city_metro   the metro it belongs to ("delhi-ncr"), so the NCR cities stay distinct
--   city_status  'resolved' | 'unresolved' | 'remote' | 'multi'
--
-- Three parts, and the split is deliberate:
--   PART 1  columns and checks, one transaction. Additive, fast, safe.
--   PART 2  the index, CONCURRENTLY, OUTSIDE any transaction. CREATE INDEX CONCURRENTLY cannot run
--           inside a transaction block, and the SQL editor wraps everything in one, which is the
--           error this migration hit. A plain CREATE INDEX here would take a SHARE lock and block
--           every write to jobs (ingest, cleanup, counters) for the whole build.
--   PART 3  the view, one transaction, rebuilt from the LIVE definition rather than from
--           20261203a_jobs_public_signed_in_salary.sql.
--
-- PART 3 IS THE DANGEROUS ONE AND IT IS REBUILT, NOT COPIED. Production's jobs_public is not the
-- 20261203a body: 20261206b (masking, applied in production from an unmerged branch) replaced the
-- salary gate with a subscription check and masked `location` behind the same check. Replaying the
-- 20261203a body would show the free-text location to every anonymous visitor and give salary to
-- every signed-in Free user. The SELECT below is production's own pg_get_viewdef output with the four
-- city columns appended, so the masking survives and the column order is unchanged.
--
-- PRE-CHECK before PART 3 (must still hold at apply time; if it does not, rebuild from the live body):
--   SELECT pg_get_viewdef('public.jobs_public'::regclass, true) ILIKE '%viewer.is_paid THEN jobs.location%';  -- true
--   SELECT count(*) FROM information_schema.columns
--    WHERE table_schema='public' AND table_name='jobs_public';                                                -- 32 before this
--
-- ROLLBACK (manual):
--   -- PART 3: restore the previous view body (production's own pg_get_viewdef before this migration)
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_city_active_idx;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_city_status_check;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_city_source_check;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS city_status;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS city_metro;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS city_source;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS city;
-- ==============================================================================

-- ---------------------------------------------------------------------------
-- PART 1 - columns and checks. One transaction.
-- ---------------------------------------------------------------------------
BEGIN;

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS city TEXT,
  ADD COLUMN IF NOT EXISTS city_source TEXT,
  ADD COLUMN IF NOT EXISTS city_metro TEXT,
  ADD COLUMN IF NOT EXISTS city_status TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_city_source_check') THEN
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_city_source_check
      CHECK (city_source IS NULL OR city_source IN ('location', 'title', 'description'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_city_status_check') THEN
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_city_status_check
      CHECK (city_status IS NULL OR city_status IN ('resolved', 'unresolved', 'remote', 'multi'));
  END IF;
END $$;

COMMIT;

-- ---------------------------------------------------------------------------
-- PART 2 - the index. NOT in a transaction, and NOT with a lock.
--
-- Run this statement on its own (SQL editor: statement by statement, or a direct psql connection).
-- If it fails it leaves an INVALID index behind: it does not serve queries but it does cost writes.
-- Detect with:
--   SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--    WHERE NOT i.indisvalid AND c.relname = 'jobs_city_active_idx';
-- Recover with DROP INDEX CONCURRENTLY IF EXISTS public.jobs_city_active_idx; then run it again.
-- ---------------------------------------------------------------------------
CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_city_active_idx
  ON public.jobs (country_code, city)
  WHERE city IS NOT NULL AND is_active;

-- Verify it built and is valid:
--   SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--    WHERE c.relname = 'jobs_city_active_idx';

-- ---------------------------------------------------------------------------
-- PART 3 - the view, rebuilt from production's live definition. One transaction.
-- ---------------------------------------------------------------------------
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
  WHERE jobs.is_active = true;;

COMMIT;
