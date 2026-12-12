-- ==============================================================================
-- Migration: a resolved city on jobs, with the field it came from and its metro
-- Date: 2026-12-12
--
-- Why: place lives only in the free-text `location` today, and is turned into a city at read time by
-- src/lib/geo/cities.ts - 44 trusted cities, six in India, with Gurgaon and Gurugram both folded into a
-- single "Delhi NCR" bucket. Measured live 12 Dec: a search for "Gurgaon" returns 517 India rows and
-- "Gurugram" returns 1,504, with no row carrying both spellings, while the Radar reports one combined
-- "Delhi NCR" figure of 4,003. One place, two names, three numbers, and no way to browse it.
--
-- What this adds:
--   city         the resolved city id from the trusted map ("gurugram", "bengaluru", "mumbai", ...)
--   city_source  which field produced it: 'location' | 'title' | 'description'. NULL = unresolved.
--                Recorded so a wrong city can be traced to the field that produced it.
--   city_metro   the metro a city belongs to ("delhi-ncr"), so Delhi, New Delhi, Noida, Greater Noida,
--                Gurugram, Faridabad and Ghaziabad stay distinct cities inside one metro rather than being
--                collapsed into a single NCR bucket.
--   city_status  'resolved' | 'unresolved' | 'remote' | 'multi'. The owner's rule is that every active job is
--                either classified to a verified city or explicitly marked unresolved, remote or multi-location -
--                a null city alone cannot say which of the three it is, and the browse has to tell them apart.
--
-- Nothing is overwritten: existing values are only ever filled where city IS NULL, and the read-time map
-- in src/lib/geo/cities.ts stays in place until the column is backfilled and verified.
--
-- city is exposed to guests on jobs_public on purpose: a city is not identifying, and masking it means a
-- visitor who is not signed in can never use place-wise discovery. The full `location` string stays masked
-- exactly as it is today. Only these three columns are added to the unmasked set.
--
-- PRE-CHECK (owner or DB agent, before running): SELECT pg_get_viewdef('public.jobs_public'::regclass, true);
-- must match the SELECT below up to salary_period, in this order. If production differs, stop: CREATE OR
-- REPLACE VIEW cannot reorder or drop columns, and the view change must be rebuilt from the live body first.
-- ==============================================================================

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
       THEN salary_period END AS salary_period,
  -- Appended 2026-12-12: the resolved city. Deliberately NOT masked - a city is what makes the filter work
  -- and is not identifying. The free-text location above stays masked.
  city,
  city_source,
  city_metro,
  city_status
FROM public.jobs
WHERE is_active = true OR status = 'active';

COMMIT;

-- ==============================================================================
-- NO INDEX IN THIS FILE, DELIBERATELY.
--
-- The browse wants (country_code, city) WHERE city IS NOT NULL AND is_active. It cannot be built here:
--   * a plain CREATE INDEX on public.jobs takes a SHARE lock that blocks every write for the build, which is
--     what scripts/test-migration-index-lock-safety.ts exists to stop; and
--   * CREATE INDEX CONCURRENTLY cannot run inside a transaction block, and this file is replayed as one
--     statement by the migration harness (scripts/test-resumes-direct-write-block.ts applies it in a single
--     transaction and fails on CONCURRENTLY).
--
-- So the index is a separate, deliberate step for whoever applies this migration, run on its own after the
-- COMMIT above and not wrapped in a transaction:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_city_active_idx
--     ON public.jobs (country_code, city)
--     WHERE city IS NOT NULL AND is_active;
--
-- It can be created before or after the backfill. Before, it builds empty (every row is NULL) and the backfill
-- grows it; after, it writes 600k+ entries under a concurrent build. Either way it must not be a plain build.
-- The read path is correct without it - it is a performance index, not a correctness one.
-- ==============================================================================

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   -- restore the view without the three city columns first (the column list must match the view body
--   -- exactly, so re-run the previous CREATE OR REPLACE VIEW from 20261203a_jobs_public_signed_in_salary.sql)
--   DROP INDEX IF EXISTS public.jobs_city_active_idx;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_city_source_check;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_city_status_check;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS city_status;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS city_metro;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS city_source;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS city;
-- The backfilled values go with the columns. They are derived, not user data: nothing a reader wrote is lost,
-- and the read-time resolver in src/lib/geo/cities.ts still answers without them.
-- ============================================================================
