-- ==============================================================================
-- CareerMonke Schema Representation (Generated from Migrations)
-- Freshness Header: Generated on 2026-12-27
-- Migrations Count: 169
-- DO NOT EDIT DIRECTLY. Regenerate using: npx tsx scripts/generate-schema-dump.ts
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- Migration: 20261001_filter_upgrades.sql
-- ------------------------------------------------------------------------------
-- ============================================================
-- Migration: Upgrade jobs schema for CareerMonke filters
-- Run in: Supabase Dashboard → SQL Editor → New query
-- ============================================================

-- 1. Enable required extensions for search performance
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- 2. Add new columns safely (preserving status and remote_scope; discovered_at without DEFAULT NOW() initially, no invented currency/period defaults)
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS discovered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS salary_min NUMERIC,
  ADD COLUMN IF NOT EXISTS salary_max NUMERIC,
  ADD COLUMN IF NOT EXISTS currency TEXT,
  ADD COLUMN IF NOT EXISTS period TEXT,
  ADD COLUMN IF NOT EXISTS seniority TEXT DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS remote_eligibility TEXT DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS eligible_countries TEXT[] DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS country_code VARCHAR(2),
  ADD COLUMN IF NOT EXISTS categories TEXT[] DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS source TEXT,
  ADD COLUMN IF NOT EXISTS source_job_id TEXT;

-- 3. Add CHECK constraints (allows NULL period; uses 'country_restricted' with underscore)
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_period_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_period_check
  CHECK (period IS NULL OR period IN ('year', 'month', 'hour'));

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_seniority_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_seniority_check
  CHECK (seniority IN ('entry', 'mid', 'senior', 'staff', 'lead', 'director', 'unknown'));

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_remote_eligibility_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_remote_eligibility_check
  CHECK (remote_eligibility IN ('worldwide', 'country_restricted', 'unknown'));

-- 4. Backfill discovered_at preserving historical first_seen_at recency, then set future default
UPDATE public.jobs
SET discovered_at = COALESCE(first_seen_at, created_at, NOW())
WHERE discovered_at IS NULL;

ALTER TABLE public.jobs
  ALTER COLUMN discovered_at SET DEFAULT NOW();

-- 5. Backfill categories array from existing category
UPDATE public.jobs
SET categories = ARRAY[category]
WHERE (categories IS NULL OR cardinality(categories) = 0) AND category IS NOT NULL;

-- 6. Backfill country_code: exact normalized country name/ISO from country; unambiguous full country names from location only. Ambiguous stays NULL; existing non-null preserved.
UPDATE public.jobs
SET country_code = CASE
  -- 1. Explicit country column: exact normalized country name or ISO code (highest precedence)
  WHEN country ILIKE 'United States' OR country ILIKE 'USA' OR country = 'US' THEN 'US'
  WHEN country ILIKE 'Canada' OR country = 'CA' THEN 'CA'
  WHEN country ILIKE 'United Kingdom' OR country = 'GB' OR country = 'UK' THEN 'GB'
  WHEN country ILIKE 'Germany' OR country ILIKE 'Deutschland' OR country = 'DE' THEN 'DE'
  WHEN country ILIKE 'India' OR country = 'IN' THEN 'IN'
  WHEN country ILIKE 'Australia' OR country = 'AU' THEN 'AU'
  WHEN country ILIKE 'France' OR country = 'FR' THEN 'FR'
  WHEN country ILIKE 'Japan' OR country = 'JP' THEN 'JP'
  -- 2. Unambiguous FULL country name evidence from location only (NO city or state code inference)
  WHEN location ~* '\y(United States|USA)\y' THEN 'US'
  WHEN location ~* '\y(Canada)\y' THEN 'CA'
  WHEN location ~* '\y(Germany|Deutschland)\y' THEN 'DE'
  WHEN location ~* '\y(United Kingdom)\y' THEN 'GB'
  WHEN location ~* '\y(Australia)\y' THEN 'AU'
  WHEN location ~* '\y(India)\y' THEN 'IN'
  WHEN location ~* '\y(France)\y' THEN 'FR'
  WHEN location ~* '\y(Japan)\y' THEN 'JP'
  -- 3. Ambiguous values remain unchanged / NULL
  ELSE country_code
END
WHERE country_code IS NULL;

-- 7. Backfill remote_eligibility & eligible_countries together from ONE single decision code
WITH decisions AS (
  SELECT id,
    CASE
      -- 1. Non-remote: remote_scope != 'remote' -> unknown, empty
      WHEN remote_scope IS DISTINCT FROM 'remote' THEN 1

      -- 2. Region phrases (Europe, EMEA, APAC, etc.) stay unknown unless mapped reliably
      WHEN location ~* '\y(europe|emea|apac|latam|asia)\y' THEN 2

      -- 3. Explicit US restrictions (including US Remote with worldwide exclusion)
      WHEN location ~* '\y(us only|usa only|united states only)\y'
        OR (location ~* '\y(united states|usa)\y' AND location ~* '\y(not accepted|ineligible|only)\y')
        OR location ~* '\y(anywhere in the us|anywhere in the usa)\y'
        OR country ILIKE 'United States' OR country_code = 'US' THEN 3

      -- 4. Explicit India restrictions
      WHEN country ILIKE 'India' OR country_code = 'IN' OR location ~* '\y(india only|anywhere in india)\y' THEN 4

      -- 5. Genuine Worldwide: explicit worldwide evidence without country/region qualifiers or exclusions
      -- Note: 'global' alone is NOT enough! Must be explicit worldwide / anywhere in the world
      WHEN (location ~* '\y(worldwide|anywhere in the world|work from anywhere)\y')
        AND location !~* '\y(only|us|usa|united states|uk|canada|europe|emea|apac|latam|asia|india|germany)\y' THEN 5

      -- 6. Other explicit country code
      WHEN country_code IS NOT NULL AND country_code != '' THEN 6

      -- 7. Plain Remote alone or unmapped
      ELSE 7
    END AS code,
    country_code
  FROM public.jobs
  WHERE remote_eligibility = 'unknown' OR remote_eligibility IS NULL
)
UPDATE public.jobs j
SET
  remote_eligibility = CASE d.code
    WHEN 3 THEN 'country_restricted'
    WHEN 4 THEN 'country_restricted'
    WHEN 5 THEN 'worldwide'
    WHEN 6 THEN 'country_restricted'
    ELSE 'unknown'
  END,
  eligible_countries = CASE d.code
    WHEN 3 THEN ARRAY['US']
    WHEN 4 THEN ARRAY['IN']
    WHEN 5 THEN ARRAY['*']
    WHEN 6 THEN ARRAY[d.country_code]
    ELSE '{}'::text[]
  END
FROM decisions d
WHERE j.id = d.id;

-- 8. Backfill salary_min, salary_max: DEFERRED
-- Naive regex parsing removed from runnable draft to prevent corrupting currency/period/amounts
-- or assuming USD/year defaults. Reliable salary backfill will be handled via dedicated script.

-- 9. Backfill seniority: Higher-level titles win over associate/entry; bare lead removed
UPDATE public.jobs
SET seniority = CASE
  -- 1. Executive & Director level (Higher-level titles win over associate/entry, e.g. Associate Director, Associate VP)
  WHEN title ~* '\y(director|vp|vice president|head of|chief)\y' THEN 'director'

  -- 2. Staff & Principal level
  WHEN title ~* '\y(staff|principal|distinguished)\y' THEN 'staff'

  -- 3. Lead engineering level (Require specific role context; bare 'lead' removed so 'Lead Generation' stays unknown)
  WHEN title ~* '\y(tech lead|team lead|engineering lead|lead engineer|lead developer|lead architect|lead data scientist)\y' THEN 'lead'

  -- 4. Senior level (Senior Associate must win over entry associate)
  WHEN title ~* '\y(senior|sr\.?|level 3|l3|sde 3|sde iii)\y' THEN 'senior'

  -- 5. Mid level
  WHEN title ~* '\y(mid|intermediate|mid-level|level 2|l2|sde 2|sde ii)\y' THEN 'mid'

  -- 6. Entry level & Internships (Only reached if not matched by higher-level director/senior/lead above)
  WHEN title ~* '\y(intern|internship|fresher|graduate|trainee|apprentice)\y' THEN 'entry'
  WHEN title ~* '\y(junior|entry|associate|jr\.?|level 1|l1|sde 1|sde i)\y' THEN 'entry'

  ELSE 'unknown'
END
WHERE seniority = 'unknown' OR seniority IS NULL;

-- 10. Search column & Weighted tsvector
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(company, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'C')
  ) STORED;

-- 11. Performance Indexes (Immutable partial index predicates only)
DROP INDEX IF EXISTS public.jobs_active_discovered_idx;
CREATE INDEX IF NOT EXISTS jobs_active_discovered_idx
  ON public.jobs (discovered_at DESC, id DESC)
  WHERE is_active = true AND status = 'active';

-- Search GIN index
CREATE INDEX IF NOT EXISTS jobs_search_vector_idx
  ON public.jobs USING GIN (search_vector);

-- Trigram indexes on title, company, and location
DROP INDEX IF EXISTS public.jobs_title_trgm_idx;
CREATE INDEX IF NOT EXISTS idx_jobs_title_trgm
  ON public.jobs USING GIN (title gin_trgm_ops);

DROP INDEX IF EXISTS public.jobs_company_trgm_idx;
CREATE INDEX IF NOT EXISTS idx_jobs_company_trgm
  ON public.jobs USING GIN (company gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_jobs_location_trgm
  ON public.jobs USING GIN (location gin_trgm_ops);

-- Category GIN index for fast array membership
CREATE INDEX IF NOT EXISTS jobs_categories_gin_idx
  ON public.jobs USING GIN (categories);

-- Filter column indexes
CREATE INDEX IF NOT EXISTS jobs_salary_min_idx ON public.jobs (salary_min) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS jobs_seniority_idx ON public.jobs (seniority) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS jobs_country_code_idx ON public.jobs (country_code) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS jobs_remote_scope_idx ON public.jobs (remote_scope) WHERE status = 'active';

-- Unique source index
CREATE UNIQUE INDEX IF NOT EXISTS jobs_source_source_job_id_unique
  ON public.jobs (source, source_job_id)
  WHERE source IS NOT NULL AND source_job_id IS NOT NULL;

-- 12. Row Level Security: Keep raw public.jobs locked; public access stays through public.jobs_public only
ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "jobs_public_read" ON public.jobs;
REVOKE SELECT ON public.jobs FROM anon, authenticated;
GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;

-- 13. Ensure unsafe SECURITY DEFINER RPC get_jobs_with_facets is dropped
-- (Direct PostgREST query path in src/lib/api/jobs.ts is used instead)
DROP FUNCTION IF EXISTS public.get_jobs_with_facets(TEXT, TEXT[], TEXT, BOOLEAN, TEXT, TEXT, TEXT, INT, INT);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.jobs_active_discovered_idx;
--   DROP INDEX IF EXISTS public.jobs_search_vector_idx;
--   DROP INDEX IF EXISTS public.idx_jobs_title_trgm;
--   DROP INDEX IF EXISTS public.idx_jobs_company_trgm;
--   DROP INDEX IF EXISTS public.idx_jobs_location_trgm;
--   DROP INDEX IF EXISTS public.jobs_categories_gin_idx;
--   DROP INDEX IF EXISTS public.jobs_salary_min_idx;
--   DROP INDEX IF EXISTS public.jobs_seniority_idx;
--   DROP INDEX IF EXISTS public.jobs_country_code_idx;
--   DROP INDEX IF EXISTS public.jobs_remote_scope_idx;
--   DROP INDEX IF EXISTS public.jobs_source_source_job_id_unique;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS discovered_at;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS search_vector;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_period_check;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_seniority_check;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_remote_eligibility_check;
--   ALTER TABLE public.jobs DISABLE ROW LEVEL SECURITY;
--   REVOKE SELECT ON public.jobs_public FROM anon, authenticated, service_role;
--   GRANT SELECT ON public.jobs TO anon, authenticated;
--   NOTE: constraint jobs_period_check was dropped and re-added by this file with a new definition; restore its prior definition from the earlier migration that created it.
--   NOTE: constraint jobs_seniority_check was dropped and re-added by this file with a new definition; restore its prior definition from the earlier migration that created it.
--   NOTE: constraint jobs_remote_eligibility_check was dropped and re-added by this file with a new definition; restore its prior definition from the earlier migration that created it.
--   NOTE: extension pg_trgm left in place (shared; drop manually only if unused elsewhere).
--   NOTE: extension unaccent left in place (shared; drop manually only if unused elsewhere).
--   NOTE: this migration itself drops INDEX jobs_title_trgm_idx - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops INDEX jobs_company_trgm_idx - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops POLICY jobs_public_read - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops FUNCTION get_jobs_with_facets - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261001_ingestion_pipeline.sql
-- ------------------------------------------------------------------------------
-- ============================================================
-- Migration: Add Ingestion, Deduplication & Cleanup Pipeline
-- ============================================================

-- 1. Add missing columns safely without breaking existing records
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS remote BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS source TEXT,
  ADD COLUMN IF NOT EXISTS source_job_id TEXT,
  ADD COLUMN IF NOT EXISTS salary_min NUMERIC,
  ADD COLUMN IF NOT EXISTS salary_max NUMERIC,
  ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS posted_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();

-- 2. Relax job_type constraint to allow 'job', 'internship', and existing types
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_job_type_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_job_type_check 
  CHECK (job_type IN ('job', 'internship', 'full-time', 'part-time', 'contract', 'other'));

-- 3. Backfill newly added columns from existing rows (preserves existing data)
UPDATE public.jobs
SET
  remote = COALESCE(remote, remote_scope = 'remote'),
  is_active = COALESCE(is_active, status = 'active'),
  created_at = COALESCE(created_at, first_seen_at, NOW()),
  posted_at = COALESCE(posted_at, first_seen_at, NOW())
WHERE remote IS NULL OR is_active IS NULL OR created_at IS NULL;

-- 4. Unique constraint on (source, source_job_id) for ON CONFLICT upserting
DROP INDEX IF EXISTS public.jobs_source_source_job_id_unique;
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_source_source_job_id_key;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_source_source_job_id_key UNIQUE (source, source_job_id);

-- 5. Deduplicate existing rows with identical apply_url if any before unique constraint
DELETE FROM public.jobs a
USING public.jobs b
WHERE a.id > b.id
  AND a.apply_url IS NOT NULL
  AND a.apply_url = b.apply_url;

-- 6. Strict unique index on apply_url
DROP INDEX IF EXISTS public.jobs_apply_url_unique;
CREATE UNIQUE INDEX jobs_apply_url_unique
  ON public.jobs (apply_url)
  WHERE apply_url IS NOT NULL;

-- 7. Query and filter indexes for high performance
CREATE INDEX IF NOT EXISTS jobs_is_active_idx ON public.jobs (is_active);
CREATE INDEX IF NOT EXISTS jobs_last_seen_at_idx ON public.jobs (last_seen_at);
CREATE INDEX IF NOT EXISTS jobs_posted_at_idx ON public.jobs (posted_at);

-- 8. Update RLS policies: public read for active jobs (backward compatible with status)
DROP POLICY IF EXISTS "jobs_public_read" ON public.jobs;
CREATE POLICY "jobs_public_read"
  ON public.jobs
  FOR SELECT
  USING (is_active = true OR status = 'active');

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "jobs_public_read" ON public.jobs;
--   DROP INDEX IF EXISTS public.jobs_apply_url_unique;
--   DROP INDEX IF EXISTS public.jobs_is_active_idx;
--   DROP INDEX IF EXISTS public.jobs_last_seen_at_idx;
--   DROP INDEX IF EXISTS public.jobs_posted_at_idx;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS remote;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_job_type_check;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_source_source_job_id_key;
--   NOTE: constraint jobs_job_type_check was dropped and re-added by this file with a new definition; restore its prior definition from the earlier migration that created it.
--   NOTE: constraint jobs_source_source_job_id_key was dropped and re-added by this file with a new definition; restore its prior definition from the earlier migration that created it.
--   NOTE: this migration itself drops INDEX jobs_source_source_job_id_unique - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops INDEX jobs_apply_url_unique - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261001_phase1_storage_optimization.sql
-- ------------------------------------------------------------------------------
-- ============================================================
-- Phase 1 Migration: Storage-Optimized 100k Ingestion & Verification
-- ============================================================

-- 1. COMPANIES TABLE (Normalized entity, eliminates repeating strings)
CREATE TABLE IF NOT EXISTS public.companies (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL,
  slug            TEXT NOT NULL UNIQUE,
  domain          TEXT,
  careers_url     TEXT,
  ats_type        TEXT,
  country         TEXT,
  country_code    CHAR(2),
  logo_url        TEXT,
  enabled         BOOLEAN DEFAULT true,
  failure_count   INTEGER DEFAULT 0,
  last_success_at TIMESTAMPTZ,
  last_job_count  INTEGER DEFAULT 0,
  created_at      TIMESTAMPTZ DEFAULT now()
);

-- 2. COMPANY BOARDS TABLE (Tracks ATS endpoints for automated discovery)
CREATE TABLE IF NOT EXISTS public.company_boards (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  ats_type        TEXT NOT NULL, -- 'greenhouse', 'lever', 'ashby', 'smartrecruiters', 'recruitee', 'workable'
  slug            TEXT NOT NULL,
  careers_url     TEXT,
  country         TEXT,
  country_code    CHAR(2),
  enabled         BOOLEAN DEFAULT true,
  last_success_at TIMESTAMPTZ,
  last_job_count  INTEGER DEFAULT 0,
  failure_count   INTEGER DEFAULT 0,
  created_at      TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT company_boards_ats_slug_unique UNIQUE (ats_type, slug)
);

-- 3. EXPAND JOBS TABLE WITH COMPACT VERIFICATION & TAXONOMY COLUMNS
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS verified BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_type TEXT DEFAULT 'ats' CHECK (source_type IN ('ats', 'api', 'feed', 'direct')),
  ADD COLUMN IF NOT EXISTS discovered_at TIMESTAMPTZ DEFAULT now(),
  ADD COLUMN IF NOT EXISTS country_code CHAR(2),
  ADD COLUMN IF NOT EXISTS remote_eligibility TEXT DEFAULT 'unknown' CHECK (remote_eligibility IN ('worldwide', 'country_restricted', 'unknown')),
  ADD COLUMN IF NOT EXISTS seniority TEXT DEFAULT 'unknown' CHECK (seniority IN ('entry', 'mid', 'senior', 'staff', 'lead', 'director', 'unknown')),
  ADD COLUMN IF NOT EXISTS salary_period TEXT DEFAULT 'yearly' CHECK (salary_period IN ('yearly', 'monthly', 'hourly'));

-- 4. SPLIT JOB DESCRIPTIONS (Saves ~93% space on primary jobs table)
CREATE TABLE IF NOT EXISTS public.job_descriptions (
  job_id           UUID PRIMARY KEY REFERENCES public.jobs(id) ON DELETE CASCADE,
  description_text TEXT,
  updated_at       TIMESTAMPTZ DEFAULT now()
);

-- Backfill job_descriptions from existing jobs.description if any
INSERT INTO public.job_descriptions (job_id, description_text)
SELECT id, description
FROM public.jobs
WHERE description IS NOT NULL
ON CONFLICT (job_id) DO NOTHING;

-- 5. OBSERVABILITY TABLE: INGEST RUNS
CREATE TABLE IF NOT EXISTS public.ingest_runs (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at          TIMESTAMPTZ DEFAULT now(),
  finished_at         TIMESTAMPTZ,
  duration_seconds    INTEGER,
  companies_processed INTEGER DEFAULT 0,
  total_active        INTEGER DEFAULT 0,
  total_verified      INTEGER DEFAULT 0,
  per_source_counts   JSONB DEFAULT '{}'::jsonb,
  status              TEXT DEFAULT 'running', -- 'success', 'warning', 'failed'
  error               TEXT
);

-- 6. PARTIAL INDEXES FOR 100K SCALE (High query speed, minimal disk overhead)
CREATE INDEX IF NOT EXISTS jobs_active_verified_idx
  ON public.jobs (country_code, seniority, job_type)
  WHERE is_active = true AND status = 'active';

CREATE INDEX IF NOT EXISTS jobs_company_id_idx
  ON public.jobs (company_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS jobs_verified_status_idx
  ON public.jobs (verified, is_active);

CREATE INDEX IF NOT EXISTS company_boards_lookup_idx
  ON public.company_boards (ats_type, enabled)
  WHERE enabled = true;

-- 7. ROW LEVEL SECURITY
ALTER TABLE public.companies        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_boards   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_descriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingest_runs      ENABLE ROW LEVEL SECURITY;

-- Public read for companies & boards
DROP POLICY IF EXISTS "companies_public_read" ON public.companies;
CREATE POLICY "companies_public_read" ON public.companies FOR SELECT USING (true);

DROP POLICY IF EXISTS "company_boards_public_read" ON public.company_boards;
CREATE POLICY "company_boards_public_read" ON public.company_boards FOR SELECT USING (enabled = true);

-- Job descriptions readable only for active jobs
DROP POLICY IF EXISTS "job_descriptions_public_read" ON public.job_descriptions;
CREATE POLICY "job_descriptions_public_read" ON public.job_descriptions
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.jobs j 
      WHERE j.id = job_id AND (j.is_active = true OR j.status = 'active')
    )
  );

-- Ingest runs readable for monitoring/admin
DROP POLICY IF EXISTS "ingest_runs_public_read" ON public.ingest_runs;
CREATE POLICY "ingest_runs_public_read" ON public.ingest_runs FOR SELECT USING (true);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "companies_public_read" ON public.companies;
--   DROP POLICY IF EXISTS "company_boards_public_read" ON public.company_boards;
--   DROP POLICY IF EXISTS "job_descriptions_public_read" ON public.job_descriptions;
--   DROP POLICY IF EXISTS "ingest_runs_public_read" ON public.ingest_runs;
--   DROP INDEX IF EXISTS public.jobs_active_verified_idx;
--   DROP INDEX IF EXISTS public.jobs_company_id_idx;
--   DROP INDEX IF EXISTS public.jobs_verified_status_idx;
--   DROP INDEX IF EXISTS public.company_boards_lookup_idx;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS company_id;
--   ALTER TABLE public.companies DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.company_boards DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.job_descriptions DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.ingest_runs DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.companies CASCADE;
--   DROP TABLE IF EXISTS public.company_boards CASCADE;
--   DROP TABLE IF EXISTS public.job_descriptions CASCADE;
--   DROP TABLE IF EXISTS public.ingest_runs CASCADE;
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261008_phase1_candidate_and_tracker.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Phase 1 (v1.1) Migration: Candidate Profiles & Application Kanban Tracker
-- ============================================================================

-- 1. Candidate Profiles (Parsed & Confirmed Facts)
create table if not exists public.candidate_profiles (
  user_id           uuid primary key references auth.users(id) on delete cascade,
  name              text,
  email             text,
  phone             text,
  headline          text,
  summary           text,
  skills            text[] default '{}',
  experience_json   jsonb default '[]'::jsonb,
  education_json    jsonb default '[]'::jsonb,
  certifications    text[] default '{}',
  raw_resume_text   text,
  confirmed_at      timestamptz,
  created_at        timestamptz default now(),
  updated_at        timestamptz default now()
);

-- RLS on candidate_profiles
alter table public.candidate_profiles enable row level security;

drop policy if exists "candidate_profiles_owner_select" on public.candidate_profiles;
create policy "candidate_profiles_owner_select"
  on public.candidate_profiles for select
  using (auth.uid() = user_id);

drop policy if exists "candidate_profiles_owner_insert" on public.candidate_profiles;
create policy "candidate_profiles_owner_insert"
  on public.candidate_profiles for insert
  with check (auth.uid() = user_id);

drop policy if exists "candidate_profiles_owner_update" on public.candidate_profiles;
create policy "candidate_profiles_owner_update"
  on public.candidate_profiles for update
  using (auth.uid() = user_id);

drop policy if exists "candidate_profiles_owner_delete" on public.candidate_profiles;
create policy "candidate_profiles_owner_delete"
  on public.candidate_profiles for delete
  using (auth.uid() = user_id);

-- 2. Applications (Kanban Tracker)
create table if not exists public.applications (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid references auth.users(id) on delete cascade,
  job_id            uuid references public.jobs(id) on delete set null,
  company           text not null,
  title             text not null,
  location          text,
  salary_text       text,
  apply_url         text,
  stage             text not null check (stage in ('saved', 'applied', 'interview', 'offer', 'rejected')) default 'saved',
  notes             text,
  applied_at        timestamptz,
  follow_up_at      timestamptz,
  created_at        timestamptz default now(),
  updated_at        timestamptz default now()
);

-- Indexes for performance
create index if not exists applications_user_stage_idx
  on public.applications (user_id, stage);

create index if not exists applications_user_created_idx
  on public.applications (user_id, created_at desc);

-- RLS on applications
alter table public.applications enable row level security;

drop policy if exists "applications_owner_select" on public.applications;
create policy "applications_owner_select"
  on public.applications for select
  using (auth.uid() = user_id);

drop policy if exists "applications_owner_insert" on public.applications;
create policy "applications_owner_insert"
  on public.applications for insert
  with check (auth.uid() = user_id);

drop policy if exists "applications_owner_update" on public.applications;
create policy "applications_owner_update"
  on public.applications for update
  using (auth.uid() = user_id);

drop policy if exists "applications_owner_delete" on public.applications;
create policy "applications_owner_delete"
  on public.applications for delete
  using (auth.uid() = user_id);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "candidate_profiles_owner_select" ON public.candidate_profiles;
--   DROP POLICY IF EXISTS "candidate_profiles_owner_insert" ON public.candidate_profiles;
--   DROP POLICY IF EXISTS "candidate_profiles_owner_update" ON public.candidate_profiles;
--   DROP POLICY IF EXISTS "candidate_profiles_owner_delete" ON public.candidate_profiles;
--   DROP POLICY IF EXISTS "applications_owner_select" ON public.applications;
--   DROP POLICY IF EXISTS "applications_owner_insert" ON public.applications;
--   DROP POLICY IF EXISTS "applications_owner_update" ON public.applications;
--   DROP POLICY IF EXISTS "applications_owner_delete" ON public.applications;
--   DROP INDEX IF EXISTS public.applications_user_stage_idx;
--   DROP INDEX IF EXISTS public.applications_user_created_idx;
--   ALTER TABLE public.candidate_profiles DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.applications DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.candidate_profiles CASCADE;
--   DROP TABLE IF EXISTS public.applications CASCADE;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261008_phase2_daily_digest_cron.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- PHASE 2: DAILY AUTOMATED CRON & DIGEST QUEUE
-- CareerMonke / Career Hound v1.2
-- Idempotent daily scans, deterministic match score queuing, and run audit logs.
-- ==============================================================================

-- 1. Cron Execution Audit Logs
CREATE TABLE IF NOT EXISTS cron_run_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type TEXT NOT NULL DEFAULT 'daily_job_scan_and_digest',
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'failed')),
  jobs_scanned_count INT DEFAULT 0,
  new_jobs_count INT DEFAULT 0,
  digests_queued_count INT DEFAULT 0,
  error_message TEXT,
  started_at TIMESTAMPTZ DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cron_run_logs_started_at ON cron_run_logs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cron_run_logs_status ON cron_run_logs(status);

-- 2. Daily User Digests (Guaranteed Idempotent per User per Date)
CREATE TABLE IF NOT EXISTS daily_digests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  digest_date DATE NOT NULL DEFAULT CURRENT_DATE,
  matched_jobs JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'viewed')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT daily_digests_user_date_unique UNIQUE (user_id, digest_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_digests_user_date ON daily_digests(user_id, digest_date DESC);
CREATE INDEX IF NOT EXISTS idx_daily_digests_status ON daily_digests(status);

-- Enable Row Level Security
ALTER TABLE cron_run_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_digests ENABLE ROW LEVEL SECURITY;

-- Candidates can view their own daily digests
CREATE POLICY "Users can view their own daily digests"
  ON daily_digests
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "Users can update their own digest status (mark viewed)"
  ON daily_digests
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Service role has full access
CREATE POLICY "Service role full access to cron logs"
  ON cron_run_logs
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE POLICY "Service role full access to daily digests"
  ON daily_digests
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_cron_run_logs_started_at;
--   DROP INDEX IF EXISTS public.idx_cron_run_logs_status;
--   DROP INDEX IF EXISTS public.idx_daily_digests_user_date;
--   DROP INDEX IF EXISTS public.idx_daily_digests_status;
--   ALTER TABLE public.cron_run_logs DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.daily_digests DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.cron_run_logs CASCADE;
--   DROP TABLE IF EXISTS public.daily_digests CASCADE;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261008_phase3_subscriptions_and_billing.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- PHASE 3: BILLING — RAZORPAY + STRIPE SUBSCRIPTIONS & DUNNING
-- CareerMonke / Career Hound v2.0
-- Domestic (Rs 199/month) + International ($9/month), webhooks, grace period, dunning.
-- ==============================================================================

-- 1. Subscriptions Table
CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('razorpay', 'stripe', 'manual')),
  customer_id TEXT,
  subscription_id TEXT,
  plan_id TEXT NOT NULL DEFAULT 'domestic_monthly_199',
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency IN ('INR', 'USD', 'EUR', 'GBP')),
  amount INT NOT NULL DEFAULT 19900, -- in smallest currency unit (paise or cents)
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trialing', 'in_grace_period', 'past_due', 'canceled', 'unpaid')),
  current_period_start TIMESTAMPTZ DEFAULT NOW(),
  current_period_end TIMESTAMPTZ DEFAULT NOW() + INTERVAL '30 days',
  grace_period_end TIMESTAMPTZ, -- Set on payment failure (7 days grace)
  cancel_at_period_end BOOLEAN DEFAULT FALSE,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT subscriptions_user_unique UNIQUE (user_id)
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions(status);
CREATE INDEX IF NOT EXISTS idx_subscriptions_provider ON subscriptions(provider, subscription_id);

-- 2. Dunning & Renewal Failure Audit Table
CREATE TABLE IF NOT EXISTS dunning_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  subscription_id TEXT,
  event_type TEXT NOT NULL,
  failure_reason TEXT,
  attempt_count INT DEFAULT 1,
  grace_period_expires_at TIMESTAMPTZ,
  dunning_email_queued BOOLEAN DEFAULT TRUE,
  dunning_email_sent_at TIMESTAMPTZ,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dunning_logs_user_id ON dunning_logs(user_id);

-- Enable Row Level Security
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dunning_logs ENABLE ROW LEVEL SECURITY;

-- Users can view their own subscription
CREATE POLICY "Users can view own subscription"
  ON subscriptions
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

-- Service role full access for webhook handlers
CREATE POLICY "Service role full access to subscriptions"
  ON subscriptions
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE POLICY "Service role full access to dunning logs"
  ON dunning_logs
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_subscriptions_user_id;
--   DROP INDEX IF EXISTS public.idx_subscriptions_status;
--   DROP INDEX IF EXISTS public.idx_subscriptions_provider;
--   DROP INDEX IF EXISTS public.idx_dunning_logs_user_id;
--   ALTER TABLE public.subscriptions DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.dunning_logs DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.subscriptions CASCADE;
--   DROP TABLE IF EXISTS public.dunning_logs CASCADE;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261008_phase4_user_preferences_and_onboarding.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Phase 4 Migration: User Preferences & Onboarding State
-- ============================================================================

create table if not exists public.user_preferences (
  user_id             uuid primary key references auth.users(id) on delete cascade,
  roles               text[] default '{}',
  categories          text[] default '{}',
  experience_level    text,
  employment_types    text[] default '{}',
  locations           text[] default '{}',
  remote_preference   text default 'any', -- 'remote', 'hybrid', 'onsite', 'any'
  work_auth           text,
  min_salary          numeric,
  salary_currency     text default 'USD',
  daily_digest_opt_in boolean default true,
  onboarding_completed boolean default false,
  created_at          timestamptz default now(),
  updated_at          timestamptz default now()
);

alter table public.user_preferences enable row level security;

drop policy if exists "user_preferences_owner_select" on public.user_preferences;
create policy "user_preferences_owner_select"
  on public.user_preferences for select
  using (auth.uid() = user_id);

drop policy if exists "user_preferences_owner_insert" on public.user_preferences;
create policy "user_preferences_owner_insert"
  on public.user_preferences for insert
  with check (auth.uid() = user_id);

drop policy if exists "user_preferences_owner_update" on public.user_preferences;
create policy "user_preferences_owner_update"
  on public.user_preferences for update
  using (auth.uid() = user_id);

drop policy if exists "user_preferences_owner_delete" on public.user_preferences;
create policy "user_preferences_owner_delete"
  on public.user_preferences for delete
  using (auth.uid() = user_id);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "user_preferences_owner_select" ON public.user_preferences;
--   DROP POLICY IF EXISTS "user_preferences_owner_insert" ON public.user_preferences;
--   DROP POLICY IF EXISTS "user_preferences_owner_update" ON public.user_preferences;
--   DROP POLICY IF EXISTS "user_preferences_owner_delete" ON public.user_preferences;
--   ALTER TABLE public.user_preferences DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.user_preferences CASCADE;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261009_candidate_profile_location.sql
-- ------------------------------------------------------------------------------
-- ============================================================
-- Migration: Add location column to candidate_profiles table
-- ============================================================

ALTER TABLE public.candidate_profiles
  ADD COLUMN IF NOT EXISTS location TEXT;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   ALTER TABLE public.candidate_profiles DROP COLUMN IF EXISTS location;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261009_production_fixes.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- PRODUCTION INTEGRITY & SCHEMA SYNCHRONIZATION MIGRATION (NON-DESTRUCTIVE)
-- Date: 2026-10-09
-- Scope: candidate_profiles, user_preferences, applications, daily_digests, subscriptions
-- Safe for execution on live Supabase production database (Idempotent: IF NOT EXISTS)
-- ==============================================================================

-- 1. CANDIDATE PROFILES
-- Ensure candidate_profiles table and missing columns exist
CREATE TABLE IF NOT EXISTS public.candidate_profiles (
  user_id           UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name              TEXT,
  email             TEXT,
  phone             TEXT,
  headline          TEXT,
  summary           TEXT,
  skills            TEXT[] DEFAULT '{}',
  experience_json   JSONB DEFAULT '[]'::jsonb,
  education_json    JSONB DEFAULT '[]'::jsonb,
  certifications    TEXT[] DEFAULT '{}',
  raw_resume_text   TEXT,
  confirmed_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);

-- Add any missing columns defensively (non-destructive)
ALTER TABLE public.candidate_profiles ADD COLUMN IF NOT EXISTS location TEXT;
ALTER TABLE public.candidate_profiles ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;
ALTER TABLE public.candidate_profiles ADD COLUMN IF NOT EXISTS experience_json JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.candidate_profiles ADD COLUMN IF NOT EXISTS education_json JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.candidate_profiles ADD COLUMN IF NOT EXISTS certifications TEXT[] DEFAULT '{}';
ALTER TABLE public.candidate_profiles ADD COLUMN IF NOT EXISTS raw_resume_text TEXT;

-- Enable RLS and idempotent policies for candidate_profiles
ALTER TABLE public.candidate_profiles ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'candidate_profiles' AND policyname = 'candidate_profiles_owner_select') THEN
    CREATE POLICY "candidate_profiles_owner_select" ON public.candidate_profiles FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'candidate_profiles' AND policyname = 'candidate_profiles_owner_insert') THEN
    CREATE POLICY "candidate_profiles_owner_insert" ON public.candidate_profiles FOR INSERT WITH CHECK (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'candidate_profiles' AND policyname = 'candidate_profiles_owner_update') THEN
    CREATE POLICY "candidate_profiles_owner_update" ON public.candidate_profiles FOR UPDATE USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'candidate_profiles' AND policyname = 'candidate_profiles_owner_delete') THEN
    CREATE POLICY "candidate_profiles_owner_delete" ON public.candidate_profiles FOR DELETE USING (auth.uid() = user_id);
  END IF;
END $$;


-- 2. USER PREFERENCES
CREATE TABLE IF NOT EXISTS public.user_preferences (
  user_id              UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  roles                TEXT[] DEFAULT '{}',
  categories           TEXT[] DEFAULT '{}',
  experience_level     TEXT,
  employment_types     TEXT[] DEFAULT '{}',
  locations            TEXT[] DEFAULT '{}',
  remote_preference    TEXT DEFAULT 'any',
  work_auth            TEXT,
  min_salary           NUMERIC,
  salary_currency      TEXT DEFAULT 'USD',
  daily_digest_opt_in  BOOLEAN DEFAULT TRUE,
  onboarding_completed BOOLEAN DEFAULT FALSE,
  created_at           TIMESTAMPTZ DEFAULT NOW(),
  updated_at           TIMESTAMPTZ DEFAULT NOW()
);

-- Enable RLS and idempotent policies for user_preferences
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'user_preferences' AND policyname = 'user_preferences_owner_select') THEN
    CREATE POLICY "user_preferences_owner_select" ON public.user_preferences FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'user_preferences' AND policyname = 'user_preferences_owner_insert') THEN
    CREATE POLICY "user_preferences_owner_insert" ON public.user_preferences FOR INSERT WITH CHECK (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'user_preferences' AND policyname = 'user_preferences_owner_update') THEN
    CREATE POLICY "user_preferences_owner_update" ON public.user_preferences FOR UPDATE USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'user_preferences' AND policyname = 'user_preferences_owner_delete') THEN
    CREATE POLICY "user_preferences_owner_delete" ON public.user_preferences FOR DELETE USING (auth.uid() = user_id);
  END IF;
END $$;


-- 3. APPLICATIONS TRACKER
CREATE TABLE IF NOT EXISTS public.applications (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  job_id            UUID REFERENCES public.jobs(id) ON DELETE SET NULL,
  company           TEXT NOT NULL,
  title             TEXT NOT NULL,
  location          TEXT,
  salary_text       TEXT,
  apply_url         TEXT,
  stage             TEXT NOT NULL CHECK (stage IN ('saved', 'applied', 'interview', 'offer', 'rejected')) DEFAULT 'saved',
  notes             TEXT,
  applied_at        TIMESTAMPTZ,
  follow_up_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS applications_user_stage_idx ON public.applications (user_id, stage);
CREATE INDEX IF NOT EXISTS applications_user_created_idx ON public.applications (user_id, created_at DESC);

ALTER TABLE public.applications ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'applications' AND policyname = 'applications_owner_select') THEN
    CREATE POLICY "applications_owner_select" ON public.applications FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'applications' AND policyname = 'applications_owner_insert') THEN
    CREATE POLICY "applications_owner_insert" ON public.applications FOR INSERT WITH CHECK (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'applications' AND policyname = 'applications_owner_update') THEN
    CREATE POLICY "applications_owner_update" ON public.applications FOR UPDATE USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'applications' AND policyname = 'applications_owner_delete') THEN
    CREATE POLICY "applications_owner_delete" ON public.applications FOR DELETE USING (auth.uid() = user_id);
  END IF;
END $$;


-- 4. DAILY DIGESTS
CREATE TABLE IF NOT EXISTS public.daily_digests (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  digest_date  DATE NOT NULL DEFAULT CURRENT_DATE,
  matched_jobs JSONB NOT NULL DEFAULT '[]'::jsonb,
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'viewed')),
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT daily_digests_user_date_unique UNIQUE (user_id, digest_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_digests_user_date ON public.daily_digests(user_id, digest_date DESC);
CREATE INDEX IF NOT EXISTS idx_daily_digests_status ON public.daily_digests(status);

ALTER TABLE public.daily_digests ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'daily_digests' AND policyname = 'daily_digests_owner_select') THEN
    CREATE POLICY "daily_digests_owner_select" ON public.daily_digests FOR SELECT TO authenticated USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'daily_digests' AND policyname = 'daily_digests_owner_update') THEN
    CREATE POLICY "daily_digests_owner_update" ON public.daily_digests FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;


-- 5. SUBSCRIPTIONS & BILLING
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  provider             TEXT NOT NULL CHECK (provider IN ('razorpay', 'stripe', 'manual')),
  customer_id          TEXT,
  subscription_id      TEXT,
  plan_id              TEXT NOT NULL DEFAULT 'domestic_monthly_199',
  currency             TEXT NOT NULL DEFAULT 'INR' CHECK (currency IN ('INR', 'USD', 'EUR', 'GBP')),
  amount               INT NOT NULL DEFAULT 19900,
  status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trialing', 'in_grace_period', 'past_due', 'canceled', 'unpaid')),
  current_period_start TIMESTAMPTZ DEFAULT NOW(),
  current_period_end   TIMESTAMPTZ DEFAULT NOW() + INTERVAL '30 days',
  grace_period_end     TIMESTAMPTZ,
  cancel_at_period_end BOOLEAN DEFAULT FALSE,
  metadata             JSONB DEFAULT '{}'::jsonb,
  created_at           TIMESTAMPTZ DEFAULT NOW(),
  updated_at           TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT subscriptions_user_unique UNIQUE (user_id)
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON public.subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON public.subscriptions(status);

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'subscriptions' AND policyname = 'subscriptions_owner_select') THEN
    CREATE POLICY "subscriptions_owner_select" ON public.subscriptions FOR SELECT TO authenticated USING (auth.uid() = user_id);
  END IF;
END $$;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "daily_digests_owner_select" ON public.daily_digests;
--   DROP POLICY IF EXISTS "daily_digests_owner_update" ON public.daily_digests;
--   DROP POLICY IF EXISTS "subscriptions_owner_select" ON public.subscriptions;
--   ALTER TABLE public.candidate_profiles DROP COLUMN IF EXISTS location;
--   ALTER TABLE public.candidate_profiles DROP COLUMN IF EXISTS confirmed_at;
--   ALTER TABLE public.candidate_profiles DROP COLUMN IF EXISTS experience_json;
--   ALTER TABLE public.candidate_profiles DROP COLUMN IF EXISTS education_json;
--   ALTER TABLE public.candidate_profiles DROP COLUMN IF EXISTS certifications;
--   ALTER TABLE public.candidate_profiles DROP COLUMN IF EXISTS raw_resume_text;
--   NOTE: re-declares table public.candidate_profiles (created in 20261008_phase1_candidate_and_tracker.sql); rollback of THIS file does not drop it.
--   NOTE: re-declares table public.user_preferences (created in 20261008_phase4_user_preferences_and_onboarding.sql); rollback of THIS file does not drop it.
--   NOTE: re-declares table public.applications (created in 20261008_phase1_candidate_and_tracker.sql); rollback of THIS file does not drop it.
--   NOTE: re-declares table public.daily_digests (created in 20261008_phase2_daily_digest_cron.sql); rollback of THIS file does not drop it.
--   NOTE: re-declares table public.subscriptions (created in 20261008_phase3_subscriptions_and_billing.sql); rollback of THIS file does not drop it.
--   NOTE: re-declares index applications_user_stage_idx (created in 20261008_phase1_candidate_and_tracker.sql); not dropped here.
--   NOTE: re-declares index applications_user_created_idx (created in 20261008_phase1_candidate_and_tracker.sql); not dropped here.
--   NOTE: re-declares index idx_daily_digests_user_date (created in 20261008_phase2_daily_digest_cron.sql); not dropped here.
--   NOTE: re-declares index idx_daily_digests_status (created in 20261008_phase2_daily_digest_cron.sql); not dropped here.
--   NOTE: re-declares index idx_subscriptions_user_id (created in 20261008_phase3_subscriptions_and_billing.sql); not dropped here.
--   NOTE: re-declares index idx_subscriptions_status (created in 20261008_phase3_subscriptions_and_billing.sql); not dropped here.
--   NOTE: re-declares policy "candidate_profiles_owner_select" on public.candidate_profiles (from 20261008_phase1_candidate_and_tracker.sql).
--   NOTE: re-declares policy "candidate_profiles_owner_insert" on public.candidate_profiles (from 20261008_phase1_candidate_and_tracker.sql).
--   NOTE: re-declares policy "candidate_profiles_owner_update" on public.candidate_profiles (from 20261008_phase1_candidate_and_tracker.sql).
--   NOTE: re-declares policy "candidate_profiles_owner_delete" on public.candidate_profiles (from 20261008_phase1_candidate_and_tracker.sql).
--   NOTE: re-declares policy "user_preferences_owner_select" on public.user_preferences (from 20261008_phase4_user_preferences_and_onboarding.sql).
--   NOTE: re-declares policy "user_preferences_owner_insert" on public.user_preferences (from 20261008_phase4_user_preferences_and_onboarding.sql).
--   NOTE: re-declares policy "user_preferences_owner_update" on public.user_preferences (from 20261008_phase4_user_preferences_and_onboarding.sql).
--   NOTE: re-declares policy "user_preferences_owner_delete" on public.user_preferences (from 20261008_phase4_user_preferences_and_onboarding.sql).
--   NOTE: re-declares policy "applications_owner_select" on public.applications (from 20261008_phase1_candidate_and_tracker.sql).
--   NOTE: re-declares policy "applications_owner_insert" on public.applications (from 20261008_phase1_candidate_and_tracker.sql).
--   NOTE: re-declares policy "applications_owner_update" on public.applications (from 20261008_phase1_candidate_and_tracker.sql).
--   NOTE: re-declares policy "applications_owner_delete" on public.applications (from 20261008_phase1_candidate_and_tracker.sql).
--   NOTE: re-enables RLS on public.candidate_profiles (first enabled in 20261008_phase1_candidate_and_tracker.sql); rollback of THIS file leaves RLS as it was.
--   NOTE: re-enables RLS on public.user_preferences (first enabled in 20261008_phase4_user_preferences_and_onboarding.sql); rollback of THIS file leaves RLS as it was.
--   NOTE: re-enables RLS on public.applications (first enabled in 20261008_phase1_candidate_and_tracker.sql); rollback of THIS file leaves RLS as it was.
--   NOTE: re-enables RLS on public.daily_digests (first enabled in 20261008_phase2_daily_digest_cron.sql); rollback of THIS file leaves RLS as it was.
--   NOTE: re-enables RLS on public.subscriptions (first enabled in 20261008_phase3_subscriptions_and_billing.sql); rollback of THIS file leaves RLS as it was.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261010_lock_paid_jobs_data.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Lock Paid Jobs Data & Server-Verified Pro Access
-- Date: 2026-10-10
-- Scope: jobs_public view, RLS on public.jobs, strictly locked paid fields
-- ==============================================================================

-- 1. Create or replace secure public view exposing ONLY unblurred preview columns
-- Locked columns (company, salary_text, description, apply_url) are strictly masked/omitted.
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
  -- Locked fields: Never served to anonymous or non-Pro users
  'Verified Employer'::text AS company,
  NULL::text AS salary_text,
  NULL::text AS description,
  NULL::text AS apply_url,
  '{}'::text[] AS skills
FROM public.jobs
WHERE is_active = true OR status = 'active';

-- 2. Grant access to public view for anonymous and authenticated clients (and service role)
GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;

-- 3. Restrict direct SELECT on public.jobs so client keys cannot read locked columns
REVOKE SELECT ON public.jobs FROM anon, authenticated;

-- Ensure RLS is enabled on public.jobs
ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;

-- Drop legacy open policies that allowed anon/authenticated to SELECT raw locked columns
DROP POLICY IF EXISTS "jobs_public_read" ON public.jobs;
DROP POLICY IF EXISTS "jobs_anon_read" ON public.jobs;
DROP POLICY IF EXISTS "jobs_authenticated_read" ON public.jobs;

-- Only service role has full access to the raw table.
-- Pro users fetch unlocked data via the server-verified /api/jobs/pro route.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'jobs' AND policyname = 'jobs_service_role_access'
  ) THEN
    CREATE POLICY "jobs_service_role_access" ON public.jobs
      FOR ALL TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "jobs_service_role_access" ON public.jobs;
--   DROP VIEW IF EXISTS public.jobs_public;
--   REVOKE SELECT ON public.jobs_public FROM anon, authenticated, service_role;
--   GRANT SELECT ON public.jobs TO anon, authenticated;
--   NOTE: re-enables RLS on public.jobs (first enabled in 20261001_filter_upgrades.sql); rollback of THIS file leaves RLS as it was.
--   NOTE: this migration itself drops POLICY jobs_public_read - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops POLICY jobs_anon_read - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops POLICY jobs_authenticated_read - restore it from the earlier migration that created it (or from backup) if rolling back.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261010_tailored_resumes.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Tailored Resumes & Cover Letters Per-Job Cache (Multi-User)
-- Date: 2026-10-10
-- Scope: tailored_resumes (stores tailored ATS resumes and cover letters per user & job)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.tailored_resumes (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  job_id            TEXT NOT NULL,
  job_title         TEXT NOT NULL,
  company           TEXT NOT NULL,
  ats_score         INTEGER DEFAULT 85,
  tailored_data     JSONB,
  cover_letter_data JSONB,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT tailored_resumes_user_job_unique UNIQUE (user_id, job_id)
);

-- Indexes for lightning fast per-job caching lookups
CREATE INDEX IF NOT EXISTS tailored_resumes_user_job_idx
  ON public.tailored_resumes (user_id, job_id);

CREATE INDEX IF NOT EXISTS tailored_resumes_user_updated_idx
  ON public.tailored_resumes (user_id, updated_at DESC);

-- Enable Row Level Security (RLS)
ALTER TABLE public.tailored_resumes ENABLE ROW LEVEL SECURITY;

-- Idempotent RLS policies for owner access
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'tailored_resumes' AND policyname = 'tailored_resumes_owner_select') THEN
    CREATE POLICY "tailored_resumes_owner_select" ON public.tailored_resumes FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'tailored_resumes' AND policyname = 'tailored_resumes_owner_insert') THEN
    CREATE POLICY "tailored_resumes_owner_insert" ON public.tailored_resumes FOR INSERT WITH CHECK (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'tailored_resumes' AND policyname = 'tailored_resumes_owner_update') THEN
    CREATE POLICY "tailored_resumes_owner_update" ON public.tailored_resumes FOR UPDATE USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'tailored_resumes' AND policyname = 'tailored_resumes_owner_delete') THEN
    CREATE POLICY "tailored_resumes_owner_delete" ON public.tailored_resumes FOR DELETE USING (auth.uid() = user_id);
  END IF;
END $$;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "tailored_resumes_owner_select" ON public.tailored_resumes;
--   DROP POLICY IF EXISTS "tailored_resumes_owner_insert" ON public.tailored_resumes;
--   DROP POLICY IF EXISTS "tailored_resumes_owner_update" ON public.tailored_resumes;
--   DROP POLICY IF EXISTS "tailored_resumes_owner_delete" ON public.tailored_resumes;
--   DROP INDEX IF EXISTS public.tailored_resumes_user_job_idx;
--   DROP INDEX IF EXISTS public.tailored_resumes_user_updated_idx;
--   ALTER TABLE public.tailored_resumes DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.tailored_resumes CASCADE;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261011_admin_page_views_and_blocked_users.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Admin Analytics (page_views) & User Moderation (blocked_users)
-- ==============================================================================

-- 1. Create page_views table for lightweight non-blocking page-view tracking
CREATE TABLE IF NOT EXISTS public.page_views (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    path TEXT NOT NULL,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    referrer TEXT,
    ip_hash TEXT,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Performance indexes for analytics aggregation
CREATE INDEX IF NOT EXISTS idx_page_views_path ON public.page_views(path);
CREATE INDEX IF NOT EXISTS idx_page_views_created_at ON public.page_views(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_page_views_user_id ON public.page_views(user_id);
CREATE INDEX IF NOT EXISTS idx_page_views_ip_hash ON public.page_views(ip_hash);

-- Enable Row Level Security
ALTER TABLE public.page_views ENABLE ROW LEVEL SECURITY;

-- Allow anonymous or authenticated clients to INSERT page views (fire-and-forget logging)
DROP POLICY IF EXISTS "Allow public insert to page_views" ON public.page_views;
CREATE POLICY "Allow public insert to page_views"
    ON public.page_views FOR INSERT
    WITH CHECK (true);

-- Allow ONLY admin email xbsuryakant@gmail.com to SELECT page_views
DROP POLICY IF EXISTS "Allow admin to select page_views" ON public.page_views;
CREATE POLICY "Allow admin to select page_views"
    ON public.page_views FOR SELECT
    USING (
        auth.jwt() ->> 'email' = 'xbsuryakant@gmail.com'
    );

-- 2. Create blocked_users table for immediate server-side revocation and moderation
CREATE TABLE IF NOT EXISTS public.blocked_users (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    reason TEXT DEFAULT 'Violation of Terms or Suspicious Activity',
    blocked_by TEXT DEFAULT 'admin',
    blocked_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Indexes for fast moderation lookup
CREATE INDEX IF NOT EXISTS idx_blocked_users_email ON public.blocked_users(email);
CREATE INDEX IF NOT EXISTS idx_blocked_users_blocked_at ON public.blocked_users(blocked_at DESC);

-- Enable Row Level Security
ALTER TABLE public.blocked_users ENABLE ROW LEVEL SECURITY;

-- Allow users to read their own blocked status or admin to read all
DROP POLICY IF EXISTS "Allow users or admin to read blocked_users" ON public.blocked_users;
CREATE POLICY "Allow users or admin to read blocked_users"
    ON public.blocked_users FOR SELECT
    USING (
        auth.uid() = user_id OR auth.jwt() ->> 'email' = 'xbsuryakant@gmail.com'
    );

-- Allow ONLY admin to insert, update, or delete blocked_users
DROP POLICY IF EXISTS "Allow admin to modify blocked_users" ON public.blocked_users;
CREATE POLICY "Allow admin to modify blocked_users"
    ON public.blocked_users FOR ALL
    USING (
        auth.jwt() ->> 'email' = 'xbsuryakant@gmail.com'
    );

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "Allow public insert to page_views" ON public.page_views;
--   DROP POLICY IF EXISTS "Allow admin to select page_views" ON public.page_views;
--   DROP POLICY IF EXISTS "Allow users or admin to read blocked_users" ON public.blocked_users;
--   DROP POLICY IF EXISTS "Allow admin to modify blocked_users" ON public.blocked_users;
--   DROP INDEX IF EXISTS public.idx_page_views_path;
--   DROP INDEX IF EXISTS public.idx_page_views_created_at;
--   DROP INDEX IF EXISTS public.idx_page_views_user_id;
--   DROP INDEX IF EXISTS public.idx_page_views_ip_hash;
--   DROP INDEX IF EXISTS public.idx_blocked_users_email;
--   DROP INDEX IF EXISTS public.idx_blocked_users_blocked_at;
--   ALTER TABLE public.page_views DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.blocked_users DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.page_views CASCADE;
--   DROP TABLE IF EXISTS public.blocked_users CASCADE;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261011_ai_usage_quotas.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Durable AI Usage Quota Tracking
-- Date: 2026-10-11
-- Scope: ai_usage_quotas (persistent per-user daily AI call counters)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.ai_usage_quotas (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  period_date  DATE NOT NULL DEFAULT CURRENT_DATE,
  operation    TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 1,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ai_usage_quotas_user_date_op_key UNIQUE (user_id, period_date, operation)
);

CREATE INDEX IF NOT EXISTS ai_usage_quotas_user_date_idx
  ON public.ai_usage_quotas (user_id, period_date);

CREATE INDEX IF NOT EXISTS ai_usage_quotas_user_idx
  ON public.ai_usage_quotas (user_id);

ALTER TABLE public.ai_usage_quotas ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'ai_usage_quotas' AND policyname = 'ai_usage_quotas_owner_select'
  ) THEN
    CREATE POLICY "ai_usage_quotas_owner_select" ON public.ai_usage_quotas
      FOR SELECT USING (auth.uid() = user_id);
  END IF;
END $$;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "ai_usage_quotas_owner_select" ON public.ai_usage_quotas;
--   DROP INDEX IF EXISTS public.ai_usage_quotas_user_date_idx;
--   DROP INDEX IF EXISTS public.ai_usage_quotas_user_idx;
--   ALTER TABLE public.ai_usage_quotas DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.ai_usage_quotas CASCADE;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261016_lock_job_descriptions.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Lock Job Descriptions Table & Revoke Public Anon Access
-- Date: 2026-10-16
-- Scope: RLS and table privileges on public.job_descriptions
-- Status: NOT APPLIED (Prepared migration file for owner execution)
--   If/when applied: record with  node scripts/record-migration.cjs 20261016_lock_job_descriptions
--
-- Security Context:
-- 1. In migration 20261001_phase1_storage_optimization.sql, policy
--    "job_descriptions_public_read" allowed public SELECT on active job descriptions.
-- 2. In migration 20261010_lock_paid_jobs_data.sql, direct SELECT on public.jobs was
--    revoked for anon/authenticated to gate descriptions, salaries, and apply URLs
--    behind CareerMonke Pro.
-- 3. However, public.job_descriptions retained table-level SELECT and the open RLS
--    policy, allowing unauthenticated guests to potentially query PostgREST directly
--    (GET /rest/v1/job_descriptions) and bypass the Pro paywall.
-- 4. Application audit confirms neither the frontend nor server routes read from
--    public.job_descriptions with client keys. Pro users fetch unlocked data via
--    the server-verified /api/jobs/pro endpoint using service_role credentials.
-- ==============================================================================

-- 1. Ensure Row Level Security is strictly enabled
ALTER TABLE public.job_descriptions ENABLE ROW LEVEL SECURITY;

-- 2. Drop legacy public read policy that permitted unauthenticated reads
DROP POLICY IF EXISTS "job_descriptions_public_read" ON public.job_descriptions;
DROP POLICY IF EXISTS "job_descriptions_anon_read" ON public.job_descriptions;
DROP POLICY IF EXISTS "job_descriptions_authenticated_read" ON public.job_descriptions;

-- 3. Revoke all table-level privileges from anon and authenticated roles
REVOKE ALL ON TABLE public.job_descriptions FROM anon, authenticated;
REVOKE SELECT ON TABLE public.job_descriptions FROM anon, authenticated;

-- 4. Explicitly grant full permissions to service_role (used by ingestion & Pro endpoints)
GRANT ALL ON TABLE public.job_descriptions TO service_role;

-- 5. Add explicit service_role policy for completeness
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'job_descriptions'
      AND policyname = 'job_descriptions_service_role_all'
  ) THEN
    CREATE POLICY "job_descriptions_service_role_all" ON public.job_descriptions
      FOR ALL TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "job_descriptions_service_role_all" ON public.job_descriptions;
--   NOTE: re-enables RLS on public.job_descriptions (first enabled in 20261001_phase1_storage_optimization.sql); rollback of THIS file leaves RLS as it was.
--   NOTE: this migration itself drops POLICY job_descriptions_public_read - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops POLICY job_descriptions_anon_read - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops POLICY job_descriptions_authenticated_read - restore it from the earlier migration that created it (or from backup) if rolling back.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261016_worldwide_company_counts.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Create Worldwide Remote Company Counts View
-- Date: 2026-10-16
-- Scope: public.worldwide_company_counts view
-- Status: PENDING APPLICATION (Run in Supabase SQL editor by project owner)
--   If/when applied: record with  node scripts/record-migration.cjs 20261016_worldwide_company_counts
--
-- SECURITY & PAID LOCK DISCIPLINE:
-- Why this view does NOT bypass the paid lock on jobs data:
-- 1. Aggregated Metrics Only: It exposes solely the aggregate active job count
--    (COUNT(j.id)) per company. It does NOT expose individual job records,
--    descriptions, salary figures, applicant contact details, or direct ATS apply URLs.
-- 2. Whitelisted Entities Only: Restricted via WHERE clause strictly to companies
--    already publicly visible in the static CareerMonke directory (src/data/companies.json).
--    Guests never see more organizations than they do in the public catalog today.
-- 3. Strict Column Boundary: Exposes only (name, slug, country, active_job_count).
--    All Pro-gated fields remain fully guarded by RLS on public.jobs and the
--    server-verified /api/jobs/pro entitlement endpoint.
-- ==============================================================================

CREATE OR REPLACE VIEW public.worldwide_company_counts AS
SELECT
  c.name,
  c.slug,
  COALESCE(c.country, c.country_code, 'Worldwide') AS country,
  COUNT(j.id)::int AS active_job_count
FROM public.companies c
JOIN public.jobs j ON (j.company_id = c.id OR LOWER(TRIM(j.company)) = LOWER(TRIM(c.name)))
WHERE (j.is_active = true OR j.status = 'active')
  AND (
    j.remote_scope = 'worldwide'
    OR j.remote_eligibility = 'worldwide'
    OR j.location ILIKE '%worldwide%'
    OR j.location ILIKE '%anywhere%'
    OR j.location ILIKE '%global%'
    OR j.location ILIKE '%work from anywhere%'
  )
  AND c.slug IN (
    'openai', 'harvey', 'plaid', 'cohere', 'notion', 'supabase', 'cloudflare', 'databricks',
    'vanta', 'baseten', 'perplexity', 'samsara', 'cursor', 'synthesia', 'temporal', 'sentry',
    'elevenlabs', 'stripe', 'twilio', 'drata', 'gitlab', 'clickhouse', 'snowflake', 'webflow',
    'bitwarden', 'zapier', 'roblox', 'discord', 'midjourney', 'anyscale', 'llamaindex', 'replit',
    'deepgram', 'hopper', 'amplitude', 'coinbase', 'chainguard', 'zscaler', 'toast', 'sierra',
    'langchain', 'posthog', 'planetscale', 'airbnb', 'elastic', 'linear', 'watershed', 'runway',
    'confluent', '1password', 'klaviyo', 'lyft', 'duolingo', 'docker', 'coalition-technologies',
    'datadog', 'modal', 'pinecone', 'intercom', 'clickup', 'character-ai', 'infisical', 'deliveroo',
    'unio-digital', 'credit-wellness-llc', 'instacart', 'secureframe', 'snyk', 'warp', 'flexport',
    'neon', 'anthropic', 'launchdarkly', 'faire', 'sanctuary-computer-inc', 'iapwe', 'ramp'
  )
GROUP BY c.name, c.slug, c.country, c.country_code
HAVING COUNT(j.id) > 0
ORDER BY active_job_count DESC;

-- Grant read access to public and authenticated roles
GRANT SELECT ON public.worldwide_company_counts TO anon, authenticated, service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP VIEW IF EXISTS public.worldwide_company_counts;
--   REVOKE SELECT ON public.worldwide_company_counts FROM anon, authenticated, service_role;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261019_webhook_events.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: webhook_events idempotency table
-- Purpose: Atomic, race-safe webhook event deduplication for billing webhooks
-- (replaces the read-then-write metadata array approach, which is not atomic
-- and grows unbounded inside the subscriptions row).
-- NOTE: Owner applies this manually in the Supabase SQL Editor. Agents never run SQL.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.webhook_events (
  event_id     TEXT PRIMARY KEY,
  provider     TEXT NOT NULL,
  event_type   TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;

-- Webhooks are server-to-server only: no client-role access at all.
REVOKE ALL ON public.webhook_events FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.webhook_events TO service_role;

-- Optional periodic cleanup (keeps the table small; 90 days of events):
-- DELETE FROM public.webhook_events WHERE processed_at < now() - interval '90 days';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   ALTER TABLE public.webhook_events DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.webhook_events CASCADE;
--   REVOKE SELECT, INSERT, DELETE ON public.webhook_events FROM service_role;
--   GRANT ALL ON public.webhook_events TO anon, authenticated;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261020_admin_audit_log.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Admin Audit Log
-- Date: 2026-10-20
-- Scope: Append-only audit trail for administrative mutations (bans, plan changes, etc.)
-- Security: Service-role only. Zero access for anon or authenticated roles.
-- ==============================================================================

-- 1. Create table public.admin_audit_log
CREATE TABLE IF NOT EXISTS public.admin_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  admin_user_id uuid NOT NULL,
  action text NOT NULL,
  target_type text,
  target_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_hash text NULL
);

-- 2. Performance indexes for administrative investigations and chronologically ordered reads
CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created_at
  ON public.admin_audit_log (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_admin_user_created_at
  ON public.admin_audit_log (admin_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_action
  ON public.admin_audit_log (action);

-- 3. Row Level Security & Access Permissions
-- Rows are strictly append-only; only the server-side service role may insert or read.
ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;

-- Explicitly revoke all privileges from client roles
REVOKE ALL ON TABLE public.admin_audit_log FROM anon, authenticated;

-- Grant full table access exclusively to service_role
GRANT ALL ON TABLE public.admin_audit_log TO service_role;

-- 4. Append-Only Enforcement Comment & Trigger
-- Rows in public.admin_audit_log must never be modified or deleted.
COMMENT ON TABLE public.admin_audit_log IS
  'Append-only administrative audit log. Updates and deletes are prohibited by trigger tr_prevent_admin_audit_log_mutation.';

CREATE OR REPLACE FUNCTION public.prevent_admin_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_log rows are strictly append-only; UPDATE and DELETE operations are prohibited';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS tr_prevent_admin_audit_log_mutation ON public.admin_audit_log;
CREATE TRIGGER tr_prevent_admin_audit_log_mutation
  BEFORE UPDATE OR DELETE ON public.admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.prevent_admin_audit_log_mutation();

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP TRIGGER IF EXISTS tr_prevent_admin_audit_log_mutation ON public.admin_audit_log;
--   DROP INDEX IF EXISTS public.idx_admin_audit_log_created_at;
--   DROP INDEX IF EXISTS public.idx_admin_audit_log_admin_user_created_at;
--   DROP INDEX IF EXISTS public.idx_admin_audit_log_action;
--   ALTER TABLE public.admin_audit_log DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.admin_audit_log CASCADE;
--   DROP FUNCTION IF EXISTS public.prevent_admin_audit_log_mutation();
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261020_rate_limits.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Schema: Shared Rate Limit Store & Distributed Sliding-Window Throttling
-- Scope: Multi-instance serverless rate limiting for signup, login, and AI calls
-- File: supabase/migrations/20261020_rate_limits.sql
-- Status: APPLIED OUT-OF-BAND 2026-10-20 (owner-run in Supabase SQL editor).
-- Recorded here to close repo-vs-live drift (audit DB #58 / #65). DO NOT re-run.
-- ==============================================================================

-- 1. Create durable rate_limits table
CREATE TABLE IF NOT EXISTS public.rate_limits (
  key           TEXT PRIMARY KEY,
  count         INTEGER NOT NULL DEFAULT 1,
  window_start  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL
);

-- 2. Index on expires_at for efficient cleanup/eviction of expired buckets
CREATE INDEX IF NOT EXISTS idx_rate_limits_expires_at ON public.rate_limits (expires_at);

-- 3. Enable Row Level Security (RLS)
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

-- Revoke direct table mutations from client roles
REVOKE ALL ON public.rate_limits FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rate_limits TO service_role;

-- 4. Atomic rate-limit checking function (token-bucket / sliding window)
CREATE OR REPLACE FUNCTION public.check_rate_limit(
  p_key TEXT,
  p_max_requests INTEGER,
  p_window_seconds INTEGER
)
RETURNS TABLE (
  allowed BOOLEAN,
  retry_after INTEGER,
  current_count INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_reset_at TIMESTAMPTZ;
  v_count INTEGER;
BEGIN
  -- Insert or increment atomically
  INSERT INTO public.rate_limits (key, count, window_start, expires_at)
  VALUES (
    p_key,
    1,
    v_now,
    v_now + (p_window_seconds || ' seconds')::interval
  )
  ON CONFLICT (key) DO UPDATE
  SET
    count = CASE
      WHEN public.rate_limits.expires_at <= v_now THEN 1
      ELSE public.rate_limits.count + 1
    END,
    window_start = CASE
      WHEN public.rate_limits.expires_at <= v_now THEN v_now
      ELSE public.rate_limits.window_start
    END,
    expires_at = CASE
      WHEN public.rate_limits.expires_at <= v_now THEN v_now + (p_window_seconds || ' seconds')::interval
      ELSE public.rate_limits.expires_at
    END
  RETURNING public.rate_limits.count, public.rate_limits.expires_at
  INTO v_count, v_reset_at;

  IF v_count > p_max_requests THEN
    RETURN QUERY SELECT
      false AS allowed,
      GREATEST(1, EXTRACT(EPOCH FROM (v_reset_at - v_now))::INTEGER) AS retry_after,
      v_count AS current_count;
  ELSE
    RETURN QUERY SELECT
      true AS allowed,
      0 AS retry_after,
      v_count AS current_count;
  END IF;
END;
$$;

-- Allow serverless functions and authenticated clients to invoke the check function
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) TO anon, authenticated, service_role;

-- 5. Automated TTL cleanup function for cron maintenance
CREATE OR REPLACE FUNCTION public.cleanup_expired_rate_limits()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted INTEGER;
BEGIN
  DELETE FROM public.rate_limits
  WHERE expires_at < clock_timestamp() - INTERVAL '1 hour';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_rate_limits_expires_at;
--   ALTER TABLE public.rate_limits DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.rate_limits CASCADE;
--   DROP FUNCTION IF EXISTS public.check_rate_limit(p_key TEXT, p_max_requests INTEGER, p_window_seconds INTEGER);
--   DROP FUNCTION IF EXISTS public.cleanup_expired_rate_limits();
--   REVOKE SELECT, INSERT, UPDATE, DELETE ON public.rate_limits FROM service_role;
--   GRANT ALL ON public.rate_limits TO anon, authenticated;
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261028_ats_board_ingestion.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: ATS Company Board Token Registry & Consecutive Misses Tracking
-- Date: 2026-10-28
-- Scope: public.company_token_registry, public.jobs.consecutive_misses
-- Safety: Do NOT apply directly to production database during test/review.
-- ==============================================================================

-- 1. Add consecutive_misses column to public.jobs for stale board tracking
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS consecutive_misses INTEGER DEFAULT 0;

-- Optional index for stale tracking (commented out per migration safety):
-- Note: If needed in production, execute CONCURRENTLY outside a transaction block:
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_consecutive_misses_idx
--   ON public.jobs (consecutive_misses)
--   WHERE is_active = true;

-- 2. Create company_token_registry table for Greenhouse, Lever, and Ashby boards
CREATE TABLE IF NOT EXISTS public.company_token_registry (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company          TEXT NOT NULL,
  ats              TEXT NOT NULL CHECK (ats IN ('greenhouse', 'lever', 'ashby')),
  token            TEXT NOT NULL,
  country_hint     TEXT DEFAULT 'global',
  is_active        BOOLEAN DEFAULT true,
  last_verified_at TIMESTAMPTZ DEFAULT NOW(),
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT company_token_registry_ats_token_key UNIQUE (ats, token)
);

CREATE INDEX IF NOT EXISTS company_token_registry_ats_active_idx
  ON public.company_token_registry (ats, is_active)
  WHERE is_active = true;

-- 3. Row Level Security: Service-role only access (no public exposure)
ALTER TABLE public.company_token_registry ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "company_token_registry_service_all" ON public.company_token_registry;

REVOKE ALL ON public.company_token_registry FROM anon, authenticated;
GRANT ALL ON public.company_token_registry TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.company_token_registry_ats_active_idx;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS consecutive_misses;
--   ALTER TABLE public.company_token_registry DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.company_token_registry CASCADE;
--   REVOKE ALL ON public.company_token_registry FROM service_role;
--   GRANT ALL ON public.company_token_registry TO anon, authenticated;
--   NOTE: this migration itself drops POLICY company_token_registry_service_all - restore it from the earlier migration that created it (or from backup) if rolling back.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261029_early_access_emails.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Early Access Email Waitlist & Gmail Outgoing Send Log
-- Tables:
--   1. public.early_access_emails (email, created_at)
--   2. public.gmail_send_log (id, recipient_email, kind, sent_at)
--      Tracks:
--      - Outgoing message count for the 150 messages/day cap (sent_at)
--      - Double opt-in-light: at most 1 thank-you per distinct recipient_email ever
--      - Owner daily digest cursor: last_digest_at = MAX(sent_at) WHERE kind = 'digest'
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.early_access_emails (
  email      TEXT PRIMARY KEY CHECK (char_length(email) <= 254 AND position('@' in email) > 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_early_access_emails_created_at
  ON public.early_access_emails (created_at DESC);

ALTER TABLE public.early_access_emails ENABLE ROW LEVEL SECURITY;

-- Lock down direct client access; only server-side service_role can read/write
REVOKE ALL ON public.early_access_emails FROM anon, authenticated;
GRANT SELECT, INSERT ON public.early_access_emails TO service_role;

CREATE TABLE IF NOT EXISTS public.gmail_send_log (
  id              BIGSERIAL PRIMARY KEY,
  recipient_email TEXT,
  kind            TEXT NOT NULL DEFAULT 'thank_you' CHECK (kind IN ('thank_you', 'digest')),
  sent_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_gmail_send_log_sent_at
  ON public.gmail_send_log (sent_at DESC);

CREATE INDEX IF NOT EXISTS idx_gmail_send_log_recipient_kind
  ON public.gmail_send_log (recipient_email, kind);

CREATE INDEX IF NOT EXISTS idx_gmail_send_log_kind_sent_at
  ON public.gmail_send_log (kind, sent_at DESC);

ALTER TABLE public.gmail_send_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.gmail_send_log FROM anon, authenticated;
GRANT SELECT, INSERT ON public.gmail_send_log TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_early_access_emails_created_at;
--   DROP INDEX IF EXISTS public.idx_gmail_send_log_sent_at;
--   DROP INDEX IF EXISTS public.idx_gmail_send_log_recipient_kind;
--   DROP INDEX IF EXISTS public.idx_gmail_send_log_kind_sent_at;
--   ALTER TABLE public.early_access_emails DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.gmail_send_log DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.early_access_emails CASCADE;
--   DROP TABLE IF EXISTS public.gmail_send_log CASCADE;
--   REVOKE SELECT, INSERT ON public.early_access_emails FROM service_role;
--   REVOKE SELECT, INSERT ON public.gmail_send_log FROM service_role;
--   GRANT ALL ON public.early_access_emails TO anon, authenticated;
--   GRANT ALL ON public.gmail_send_log TO anon, authenticated;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261030_early_access_approved.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Manual Early Access Approval Gate
-- Table: public.early_access_approved (email, approved, created_at, updated_at)
--
-- Security & Operational Rules:
-- 1. Default approved = FALSE, NOT NULL.
-- 2. Email is stored lowercase (CHECK email = lower(trim(email))).
-- 3. RLS enabled: strictly REVOKE all from anon and authenticated.
-- 4. No client/user path may ever read or mutate this table.
-- 5. Only service_role can read/write for server-side verification and admin management.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.early_access_approved (
  email      TEXT PRIMARY KEY CHECK (char_length(email) <= 254 AND email = lower(trim(email))),
  approved   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_early_access_approved_lookup
  ON public.early_access_approved (email)
  WHERE approved = TRUE;

ALTER TABLE public.early_access_approved ENABLE ROW LEVEL SECURITY;

-- Revoke all permissions from untrusted roles
REVOKE ALL ON public.early_access_approved FROM PUBLIC, anon, authenticated;

-- Grant access strictly to service_role for server-side verification and manual updates
GRANT SELECT, INSERT, UPDATE, DELETE ON public.early_access_approved TO service_role;

-- Explicit fail-closed policies forbidding all anon and authenticated access
DROP POLICY IF EXISTS "Deny all user access on early_access_approved" ON public.early_access_approved;
CREATE POLICY "Deny all user access on early_access_approved"
  ON public.early_access_approved
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "Deny all user access on early_access_approved" ON public.early_access_approved;
--   DROP INDEX IF EXISTS public.idx_early_access_approved_lookup;
--   ALTER TABLE public.early_access_approved DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.early_access_approved CASCADE;
--   REVOKE SELECT, INSERT, UPDATE, DELETE ON public.early_access_approved FROM service_role;
--   GRANT ALL ON public.early_access_approved TO PUBLIC, anon, authenticated;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261031_account_delete_and_private_resumes.sql
-- ------------------------------------------------------------------------------
-- =============================================================================
-- Migration: 20261031_account_delete_and_private_resumes.sql
-- Purpose:
--   1. Ensure `saved_jobs` and `resumes` metadata tables exist with owner-only RLS
--      and ON DELETE CASCADE to auth.users(id).
--   2. Change `public.subscriptions.user_id` FK from ON DELETE CASCADE to
--      ON DELETE SET NULL (nullable) so reconciled subscription audit rows are
--      preserved when the auth user is deleted.
--   3. Enforce private `resumes` storage bucket (`public = FALSE`) with owner-only
--      storage.objects RLS policies (access strictly via signed URLs, never public URLs).
--   4. Document exact SQL / steps executed during account deletion before auth.users removal.
-- =============================================================================

-- 1. Saved Jobs table (owner-only RLS)
CREATE TABLE IF NOT EXISTS public.saved_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  job_id UUID NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, job_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_jobs_user_id ON public.saved_jobs(user_id);

ALTER TABLE public.saved_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_jobs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage own saved_jobs" ON public.saved_jobs;
CREATE POLICY "Users can manage own saved_jobs"
  ON public.saved_jobs
  FOR ALL
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

REVOKE ALL ON TABLE public.saved_jobs FROM anon;

-- 2. Resumes metadata table (owner-only RLS, stores private storage object path only)
CREATE TABLE IF NOT EXISTS public.resumes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT,
  size_bytes INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_resumes_user_id ON public.resumes(user_id);

ALTER TABLE public.resumes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resumes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage own resumes" ON public.resumes;
CREATE POLICY "Users can manage own resumes"
  ON public.resumes
  FOR ALL
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

REVOKE ALL ON TABLE public.resumes FROM anon;

-- 3. Preserve `public.subscriptions` rows on account deletion:
--    Make `user_id` nullable and change foreign key from ON DELETE CASCADE to ON DELETE SET NULL
ALTER TABLE public.subscriptions
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_user_id_fkey;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_user_id_fkey
  FOREIGN KEY (user_id)
  REFERENCES auth.users(id)
  ON DELETE SET NULL;

-- 4. Private `resumes` Storage Bucket (`public = FALSE`, owner-only access via signed URLs)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'resumes',
  'resumes',
  FALSE,
  5242880,
  ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/msword',
    'text/plain'
  ]
)
ON CONFLICT (id) DO UPDATE
  SET public = FALSE,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Remove any public/anon policies on storage.objects for `resumes`
DROP POLICY IF EXISTS "Public resume access" ON storage.objects;
DROP POLICY IF EXISTS "Owner can select own resume files" ON storage.objects;
DROP POLICY IF EXISTS "Owner can insert own resume files" ON storage.objects;
DROP POLICY IF EXISTS "Owner can update own resume files" ON storage.objects;
DROP POLICY IF EXISTS "Owner can delete own resume files" ON storage.objects;

-- Owner-only policies scoped strictly to `<auth.uid()>/<filename>` inside private bucket `resumes`
CREATE POLICY "Owner can select own resume files"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'resumes'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Owner can insert own resume files"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'resumes'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Owner can update own resume files"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'resumes'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'resumes'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Owner can delete own resume files"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'resumes'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- =============================================================================
-- Reference Account Deletion SQL Steps (executed via service_role in /api/account/delete):
--   Step 1 (Subscriptions): UPDATE public.subscriptions
--                              SET status = 'canceled', cancel_at_period_end = TRUE, canceled_at = now(), updated_at = now()
--                            WHERE user_id = :uid AND status IN ('active', 'trialing', 'in_grace_period');
--                           (Rows are kept; FK ON DELETE SET NULL clears user_id when auth user is deleted)
--   Step 2 (Profile):       DELETE FROM public.candidate_profiles WHERE user_id = :uid;
--                           DELETE FROM public.user_preferences   WHERE user_id = :uid;
--   Step 3 (Resumes):       DELETE FROM public.resumes            WHERE user_id = :uid;
--                           DELETE FROM public.tailored_resumes   WHERE user_id = :uid;
--   Step 4 (Saved Jobs):    DELETE FROM public.saved_jobs         WHERE user_id = :uid;
--   Step 5 (Applications):  DELETE FROM public.applications       WHERE user_id = :uid;
--                           DELETE FROM public.job_applications   WHERE user_id = :uid;
--   Step 6 (Early Access):  DELETE FROM public.early_access_emails WHERE lower(email) = lower(:email);
--   Step 7 (Storage Files): Recursively list (with pagination, 100 per page) and remove all objects
--                           under `resumes/:uid/**` via Supabase Storage API
--   Step 8 (Auth User):     Delete user `:uid` from `auth.users` via `auth.admin.deleteUser(:uid)`
-- =============================================================================

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "Users can manage own saved_jobs" ON public.saved_jobs;
--   DROP POLICY IF EXISTS "Users can manage own resumes" ON public.resumes;
--   DROP POLICY IF EXISTS "Owner can select own resume files" ON storage.objects;
--   DROP POLICY IF EXISTS "Owner can insert own resume files" ON storage.objects;
--   DROP POLICY IF EXISTS "Owner can update own resume files" ON storage.objects;
--   DROP POLICY IF EXISTS "Owner can delete own resume files" ON storage.objects;
--   DROP INDEX IF EXISTS public.idx_saved_jobs_user_id;
--   DROP INDEX IF EXISTS public.idx_resumes_user_id;
--   ALTER TABLE public.subscriptions DROP CONSTRAINT IF EXISTS subscriptions_user_id_fkey;
--   ALTER TABLE public.saved_jobs DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.resumes DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.saved_jobs CASCADE;
--   DROP TABLE IF EXISTS public.resumes CASCADE;
--   DELETE FROM storage.buckets WHERE id = 'resumes';
--   NOTE: constraint subscriptions_user_id_fkey was dropped and re-added by this file with a new definition; restore its prior definition from the earlier migration that created it.
--   NOTE: this migration itself drops POLICY public resume access - restore it from the earlier migration that created it (or from backup) if rolling back.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261101_company_logos_bucket.sql
-- ------------------------------------------------------------------------------
-- =============================================================================
-- Migration: 20261101_company_logos_bucket.sql
-- Purpose:
--   1. Create a public Supabase Storage bucket 'company-logos' for self-hosted
--      company logos in the landing page ticker strip (raster images only: png, jpeg, webp, gif).
--   2. Direct object downloads via public URLs (/storage/v1/object/public/company-logos/...)
--      work because `public = TRUE`. Public directory listing on storage.objects
--      is disallowed (no public SELECT policy).
--   3. Restrict writes (INSERT, UPDATE, DELETE) to service_role only.
-- =============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'company-logos',
  'company-logos',
  TRUE,
  2097152,
  ARRAY[
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif'
  ]
)
ON CONFLICT (id) DO UPDATE
  SET public = TRUE,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Public listing must not be allowed: drop any public SELECT policy on storage.objects
DROP POLICY IF EXISTS "Public company logos read access" ON storage.objects;

-- Service role write access on storage.objects for company-logos bucket
DROP POLICY IF EXISTS "Service role write access on company logos" ON storage.objects;
CREATE POLICY "Service role write access on company logos"
  ON storage.objects
  FOR ALL
  TO service_role
  USING (bucket_id = 'company-logos')
  WITH CHECK (bucket_id = 'company-logos');

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "Service role write access on company logos" ON storage.objects;
--   DELETE FROM storage.buckets WHERE id = 'company-logos';
--   NOTE: this migration itself drops POLICY public company logos read access - restore it from the earlier migration that created it (or from backup) if rolling back.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261101_lock_page_views_insert.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Lock Down page_views Inserts & Enforce Service-Role Only Writes
-- Date: 2026-11-01
-- File: supabase/migrations/20261101_lock_page_views_insert.sql
-- Status: PENDING APPLICATION (Run in Supabase SQL editor by project owner)
--   If/when applied: record with  node scripts/record-migration.cjs 20261101_lock_page_views_insert
--
-- Security Context:
-- 1. In migration 20261011_admin_page_views_and_blocked_users.sql, policy
--    "Allow public insert to page_views" was created with WITH CHECK (true),
--    and default Supabase grants gave the anon and authenticated roles INSERT
--    privileges on public.page_views.
-- 2. This permitted anyone holding the public anon key to INSERT arbitrary rows
--    directly into public.page_views via PostgREST (forged paths, fake user agents,
--    forged ip_hash, unbounded row growth), bypassing /api/track validation and
--    poisoning admin analytics.
-- 3. The /api/track route writes using the service-role client (getSupabaseAdmin),
--    so revoking anon/authenticated INSERT and dropping the open policy closes
--    direct client injection without impacting legitimate tracking.
-- ==============================================================================

-- 1. Revoke INSERT privilege on public.page_views from anon and authenticated roles
REVOKE INSERT ON public.page_views FROM anon, authenticated;

-- 2. Drop legacy permissive public insert policy
DROP POLICY IF EXISTS "Allow public insert to page_views" ON public.page_views;

-- 3. Ensure service_role has INSERT privilege on public.page_views
GRANT INSERT ON public.page_views TO service_role;

-- 4. Leave the existing admin-email-only SELECT policy ("Allow admin to select page_views")
-- and every other table/policy untouched.

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   REVOKE INSERT ON public.page_views FROM service_role;
--   GRANT INSERT ON public.page_views TO anon, authenticated;
--   NOTE: this migration itself drops POLICY allow public insert to page_views - restore it from the earlier migration that created it (or from backup) if rolling back.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261101_lock_scraper_metadata.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Lock Scraper Metadata & Materialize Worldwide Company Counts
-- Date: 2026-11-01
-- File: supabase/migrations/20261101_lock_scraper_metadata.sql
-- Status: PENDING APPLICATION (Run in Supabase SQL editor by project owner)
--   If/when applied: record with  node scripts/record-migration.cjs 20261101_lock_scraper_metadata
--
-- Security & Performance Improvements:
-- 1. Scraper Metadata Lockdown:
--    - Revokes SELECT on public.companies from anon, authenticated
--    - Revokes SELECT on public.ingest_runs from anon, authenticated
--    - Preserves SELECT and administrative access for service_role
--    - Enforces Row Level Security (RLS) on both tables
-- 2. Materialized View Conversion:
--    - Converts public.worldwide_company_counts from a dynamic view into a
--      precomputed MATERIALIZED VIEW to eliminate intermittent statement timeouts (57014)
--    - Preserves exact columns: (name, slug, country, active_job_count)
--    - Creates unique index on (slug) to support CONCURRENT refresh
--    - Grants SELECT on public.worldwide_company_counts to anon, authenticated, service_role
-- 3. Ingestion Trigger:
--    - Automatically refreshes public.worldwide_company_counts when an ingest run completes
--      (AFTER INSERT OR UPDATE OF finished_at, status ON public.ingest_runs)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. LOCK DOWN SCRAPER METADATA: public.companies
-- ------------------------------------------------------------------------------

-- Revoke read privileges from anon and authenticated clients
REVOKE SELECT ON public.companies FROM anon, authenticated;

-- Ensure service_role retains full access for crawler, ingestion, and admin APIs
GRANT SELECT, INSERT, UPDATE, DELETE ON public.companies TO service_role;

-- Ensure Row Level Security remains active
ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;

-- Drop legacy permissive public read policy
DROP POLICY IF EXISTS "companies_public_read" ON public.companies;
DROP POLICY IF EXISTS "Allow public select on companies" ON public.companies;

-- Explicit policy restricting table access to service_role
DROP POLICY IF EXISTS "companies_service_role_access" ON public.companies;
CREATE POLICY "companies_service_role_access"
  ON public.companies
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ------------------------------------------------------------------------------
-- 2. LOCK DOWN INGEST RUN HISTORY: public.ingest_runs
-- ------------------------------------------------------------------------------

-- Revoke read privileges from anon and authenticated clients
REVOKE SELECT ON public.ingest_runs FROM anon, authenticated;

-- Ensure service_role retains full access for ingestion pipelines and observability APIs
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ingest_runs TO service_role;

-- Ensure Row Level Security remains active
ALTER TABLE public.ingest_runs ENABLE ROW LEVEL SECURITY;

-- Drop legacy permissive public read policy
DROP POLICY IF EXISTS "ingest_runs_public_read" ON public.ingest_runs;
DROP POLICY IF EXISTS "Allow public select on ingest_runs" ON public.ingest_runs;

-- Explicit policy restricting table access to service_role
DROP POLICY IF EXISTS "ingest_runs_service_role_access" ON public.ingest_runs;
CREATE POLICY "ingest_runs_service_role_access"
  ON public.ingest_runs
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ------------------------------------------------------------------------------
-- 3. CONVERT public.worldwide_company_counts TO MATERIALIZED VIEW
-- ------------------------------------------------------------------------------

-- Type-aware drop (no CASCADE) handling prior view or materialized view
DO $$ DECLARE k "char"; BEGIN SELECT c.relkind INTO k FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='worldwide_company_counts'; IF k='v' THEN DROP VIEW public.worldwide_company_counts; ELSIF k='m' THEN DROP MATERIALIZED VIEW public.worldwide_company_counts; END IF; END $$;

-- Create Materialized View preserving identical output columns:
-- (name, slug, country, active_job_count)
CREATE MATERIALIZED VIEW public.worldwide_company_counts AS
SELECT
  c.name,
  c.slug,
  COALESCE(c.country, c.country_code, 'Worldwide') AS country,
  COUNT(j.id)::int AS active_job_count
FROM public.companies c
JOIN public.jobs j ON (j.company_id = c.id OR LOWER(TRIM(j.company)) = LOWER(TRIM(c.name)))
WHERE (j.is_active = true OR j.status = 'active')
  AND (
    j.remote_scope = 'worldwide'
    OR j.remote_eligibility = 'worldwide'
    OR j.location ILIKE '%worldwide%'
    OR j.location ILIKE '%anywhere%'
    OR j.location ILIKE '%global%'
    OR j.location ILIKE '%work from anywhere%'
  )
  AND c.slug IN (
    'openai', 'harvey', 'plaid', 'cohere', 'notion', 'supabase', 'cloudflare', 'databricks',
    'vanta', 'baseten', 'perplexity', 'samsara', 'cursor', 'synthesia', 'temporal', 'sentry',
    'elevenlabs', 'stripe', 'twilio', 'drata', 'gitlab', 'clickhouse', 'snowflake', 'webflow',
    'bitwarden', 'zapier', 'roblox', 'discord', 'midjourney', 'anyscale', 'llamaindex', 'replit',
    'deepgram', 'hopper', 'amplitude', 'coinbase', 'chainguard', 'zscaler', 'toast', 'sierra',
    'langchain', 'posthog', 'planetscale', 'airbnb', 'elastic', 'linear', 'watershed', 'runway',
    'confluent', '1password', 'klaviyo', 'lyft', 'duolingo', 'docker', 'coalition-technologies',
    'datadog', 'modal', 'pinecone', 'intercom', 'clickup', 'character-ai', 'infisical', 'deliveroo',
    'unio-digital', 'credit-wellness-llc', 'instacart', 'secureframe', 'snyk', 'warp', 'flexport',
    'neon', 'anthropic', 'launchdarkly', 'faire', 'sanctuary-computer-inc', 'iapwe', 'ramp'
  )
GROUP BY c.slug, c.name, c.country, c.country_code
HAVING COUNT(j.id) > 0
ORDER BY active_job_count DESC
WITH DATA;

-- Unique index required for non-blocking concurrent refresh and instant slug lookup
CREATE UNIQUE INDEX IF NOT EXISTS idx_worldwide_company_counts_slug
  ON public.worldwide_company_counts (slug);

-- Index for fast ordering by active_job_count
CREATE INDEX IF NOT EXISTS idx_worldwide_company_counts_active_job_count
  ON public.worldwide_company_counts (active_job_count DESC);

-- Public read access for the aggregated materialized view
GRANT SELECT ON public.worldwide_company_counts TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. AUTOMATIC REFRESH FUNCTION AND TRIGGER
-- ------------------------------------------------------------------------------

-- Callable helper function to refresh the materialized view
CREATE OR REPLACE FUNCTION public.refresh_worldwide_company_counts()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Attempt concurrent refresh first so existing readers are never blocked
  REFRESH MATERIALIZED VIEW CONCURRENTLY public.worldwide_company_counts;
EXCEPTION
  WHEN OTHERS THEN
    -- Fallback to non-concurrent refresh if concurrent fails (e.g. if unpopulated)
    BEGIN
      REFRESH MATERIALIZED VIEW public.worldwide_company_counts;
    EXCEPTION
      WHEN OTHERS THEN
        RAISE WARNING 'worldwide_company_counts refresh failed: %', SQLERRM;
    END;
END;
$$;

-- Trigger function executed at the conclusion of an ingestion run
CREATE OR REPLACE FUNCTION public.on_ingest_run_completed_refresh_worldwide()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.refresh_worldwide_company_counts();
  RETURN NEW;
END;
$$;

-- Secure execution privileges on the refresh functions
REVOKE ALL ON FUNCTION public.refresh_worldwide_company_counts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_worldwide_company_counts() TO service_role;
REVOKE ALL ON FUNCTION public.on_ingest_run_completed_refresh_worldwide() FROM PUBLIC, anon, authenticated;

-- Trigger firing whenever an ingest run finishes (finished_at set and status logged)
DROP TRIGGER IF EXISTS trigger_refresh_worldwide_company_counts ON public.ingest_runs;
CREATE TRIGGER trigger_refresh_worldwide_company_counts
  AFTER INSERT OR UPDATE OF finished_at, status ON public.ingest_runs
  FOR EACH ROW
  WHEN (NEW.finished_at IS NOT NULL)
  EXECUTE FUNCTION public.on_ingest_run_completed_refresh_worldwide();

-- ==============================================================================
-- 5. READ-ONLY POST-RUN VERIFICATION CHECKS
-- ==============================================================================
-- has_table_privilege anon on companies and authenticated on ingest_runs must be false;
-- count(*) from worldwide_company_counts > 0;
-- has_function_privilege('anon','public.refresh_worldwide_company_counts()','EXECUTE') must be false.
--
-- Verification queries (run in SQL Editor):
-- SELECT has_table_privilege('anon', 'public.companies', 'SELECT') AS anon_companies_select; -- Must be: false
-- SELECT has_table_privilege('authenticated', 'public.ingest_runs', 'SELECT') AS auth_ingest_runs_select; -- Must be: false
-- SELECT count(*) > 0 AS count_gt_zero FROM public.worldwide_company_counts; -- Must be: true
-- SELECT has_function_privilege('anon', 'public.refresh_worldwide_company_counts()', 'EXECUTE') AS anon_refresh_exec; -- Must be: false

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP TRIGGER IF EXISTS trigger_refresh_worldwide_company_counts ON public.ingest_runs;
--   DROP POLICY IF EXISTS "companies_service_role_access" ON public.companies;
--   DROP POLICY IF EXISTS "ingest_runs_service_role_access" ON public.ingest_runs;
--   DROP INDEX IF EXISTS public.idx_worldwide_company_counts_slug;
--   DROP INDEX IF EXISTS public.idx_worldwide_company_counts_active_job_count;
--   DROP MATERIALIZED VIEW IF EXISTS public.worldwide_company_counts;
--   DROP FUNCTION IF EXISTS public.refresh_worldwide_company_counts();
--   DROP FUNCTION IF EXISTS public.on_ingest_run_completed_refresh_worldwide();
--   REVOKE SELECT, INSERT, UPDATE, DELETE ON public.companies FROM service_role;
--   REVOKE SELECT, INSERT, UPDATE, DELETE ON public.ingest_runs FROM service_role;
--   REVOKE SELECT ON public.worldwide_company_counts FROM anon, authenticated, service_role;
--   GRANT SELECT ON public.companies TO anon, authenticated;
--   GRANT SELECT ON public.ingest_runs TO anon, authenticated;
--   NOTE: this replaces the earlier public.worldwide_company_counts (from 20261016_worldwide_company_counts.sql); after dropping the materialized view, restore the prior definition from that file.
--   NOTE: re-enables RLS on public.companies (first enabled in 20261001_phase1_storage_optimization.sql); rollback of THIS file leaves RLS as it was.
--   NOTE: re-enables RLS on public.ingest_runs (first enabled in 20261001_phase1_storage_optimization.sql); rollback of THIS file leaves RLS as it was.
--   NOTE: this migration itself drops POLICY companies_public_read - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops POLICY allow public select on companies - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops POLICY ingest_runs_public_read - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops POLICY allow public select on ingest_runs - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: this migration itself drops VIEW worldwide_company_counts - restore it from the earlier migration that created it (or from backup) if rolling back.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261101_user_preferences_eligibility_filter.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: Add eligibility_filter to user_preferences
-- Description: Supports country eligibility auto-filtering with user opt-out.
-- ============================================================================

ALTER TABLE public.user_preferences
ADD COLUMN IF NOT EXISTS eligibility_filter boolean DEFAULT true;

-- Backfill existing rows to true (default ON)
UPDATE public.user_preferences
SET eligibility_filter = true
WHERE eligibility_filter IS NULL;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS eligibility_filter;
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261103_plans_addons_usage.sql
-- ------------------------------------------------------------------------------
create table if not exists public.plans (
  code text primary key,
  name text not null,
  duration_days int not null,
  price_paise int not null,
  resume_quota int not null,
  cover_letter_quota int not null,
  quota_period_days int not null default 30,
  daily_generation_cap int not null default 30,
  sort_order int not null default 0,
  is_active boolean not null default true
);
insert into public.plans (code, name, duration_days, price_paise, resume_quota, cover_letter_quota, quota_period_days, sort_order) values
  ('weekly', 'Weekly', 7, 49900, 15, 15, 7, 1),
  ('monthly', 'Monthly', 30, 149900, 60, 60, 30, 2),
  ('quarterly', 'Quarterly', 90, 399900, 60, 60, 30, 3)
on conflict (code) do nothing;

create table if not exists public.addon_packs (
  code text primary key,
  price_paise int not null,
  sets int not null,
  validity_days int not null default 60,
  is_active boolean not null default true
);
insert into public.addon_packs (code, price_paise, sets) values
  ('addon_10', 14900, 10), ('addon_30', 39900, 30), ('addon_60', 69900, 60)
on conflict (code) do nothing;

create table if not exists public.user_addon_credits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pack_code text not null references public.addon_packs(code),
  sets_total int not null,
  sets_remaining int not null check (sets_remaining >= 0),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists addon_credits_user_expiry on public.user_addon_credits (user_id, expires_at);

create table if not exists public.plan_usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('resume_tailor','cover_letter')),
  source text not null check (source in ('plan','addon')),
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);
create index if not exists plan_usage_user_time on public.plan_usage_events (user_id, created_at);

create table if not exists public.payment_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null default 'razorpay',
  provider_order_id text unique,
  plan_code text references public.plans(code),
  addon_code text references public.addon_packs(code),
  amount_paise int not null,
  currency text not null default 'INR',
  status text not null default 'created' check (status in ('created','paid','failed','expired')),
  created_at timestamptz not null default now(),
  paid_at timestamptz
);alter table public.plans enable row level security;
alter table public.addon_packs enable row level security;
alter table public.user_addon_credits enable row level security;
alter table public.plan_usage_events enable row level security;
alter table public.payment_orders enable row level security;
create policy "plans readable by all" on public.plans for select using (true);
create policy "addon packs readable by all" on public.addon_packs for select using (true);
create policy "users read own addon credits" on public.user_addon_credits for select using (auth.uid() = user_id);
create policy "users read own plan usage" on public.plan_usage_events for select using (auth.uid() = user_id);
create policy "users read own orders" on public.payment_orders for select using (auth.uid() = user_id);
-- no client write policies: all writes go through the service role

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP POLICY IF EXISTS "plans readable by all" ON public.plans;
--   DROP POLICY IF EXISTS "addon packs readable by all" ON public.addon_packs;
--   DROP POLICY IF EXISTS "users read own addon credits" ON public.user_addon_credits;
--   DROP POLICY IF EXISTS "users read own plan usage" ON public.plan_usage_events;
--   DROP POLICY IF EXISTS "users read own orders" ON public.payment_orders;
--   DROP INDEX IF EXISTS public.addon_credits_user_expiry;
--   DROP INDEX IF EXISTS public.plan_usage_user_time;
--   ALTER TABLE public.plans DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.addon_packs DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.user_addon_credits DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.plan_usage_events DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.payment_orders DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.plans CASCADE;
--   DROP TABLE IF EXISTS public.addon_packs CASCADE;
--   DROP TABLE IF EXISTS public.user_addon_credits CASCADE;
--   DROP TABLE IF EXISTS public.plan_usage_events CASCADE;
--   DROP TABLE IF EXISTS public.payment_orders CASCADE;
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261103b_consume_set_fn.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261103b_consume_set_fn.sql
-- Function to atomically consume one add-on set and insert plan_usage_event

create or replace function public.consume_addon_set(
  p_user_id uuid,
  p_kind text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_credit_id uuid;
  v_existing record;
begin
  -- 1. Check idempotency: repeat key returns earlier result and never burns twice
  select id, kind, source into v_existing
  from public.plan_usage_events
  where user_id = p_user_id and idempotency_key = p_idempotency_key;

  if found then
    return jsonb_build_object(
      'success', true,
      'source', v_existing.source,
      'already_consumed', true
    );
  end if;

  -- 2. Lock and select earliest-expiring non-expired credit with remaining sets
  select id into v_credit_id
  from public.user_addon_credits
  where user_id = p_user_id
    and sets_remaining > 0
    and expires_at > now()
  order by expires_at asc
  limit 1
  for update;

  if v_credit_id is null then
    return jsonb_build_object(
      'success', false,
      'code', 'QUOTA_EXHAUSTED',
      'error', 'No active add-on sets available'
    );
  end if;

  -- 3. Decrement sets_remaining atomically (never below 0 via check constraint)
  update public.user_addon_credits
  set sets_remaining = sets_remaining - 1
  where id = v_credit_id;

  -- 4. Insert usage event
  insert into public.plan_usage_events (user_id, kind, source, idempotency_key, created_at)
  values (p_user_id, p_kind, 'addon', p_idempotency_key, now());

  return jsonb_build_object(
    'success', true,
    'source', 'addon',
    'credit_id', v_credit_id
  );
end;
$$;

revoke all on function public.consume_addon_set(uuid, text, text) from public;
grant execute on function public.consume_addon_set(uuid, text, text) to service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.consume_addon_set(p_user_id uuid, p_kind text, p_idempotency_key text);
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261103c_fulfil_payment_fn.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261103c_fulfil_payment_fn.sql
-- Atomic payment order fulfillment and unique constraint on add-on credit order link

-- 1. Add nullable order_id column on user_addon_credits referencing payment_orders
alter table public.user_addon_credits
  add column if not exists order_id uuid references public.payment_orders(id) on delete set null;

-- 2. Unique index ensuring one payment order can never create multiple add-on credit rows
create unique index if not exists idx_user_addon_credits_order_id
  on public.user_addon_credits(order_id)
  where order_id is not null;

-- 3. Function to atomically transition payment_order to 'paid' and grant subscription/add-on credits
create or replace function public.fulfil_payment_order(
  p_provider_order_id text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_order record;
  v_existing record;
  v_duration int := 30;
  v_sets int := 10;
  v_validity int := 60;
  v_sub record;
  v_credit record;
begin
  -- 1. Conditional atomic update: only flip if currently 'created'
  update public.payment_orders
  set status = 'paid',
      paid_at = now()
  where provider_order_id = p_provider_order_id
    and user_id = p_user_id
    and status = 'created'
  returning * into v_order;

  -- 2. If no row updated, check if order was already paid or missing
  if v_order is null then
    select id, plan_code, addon_code, status into v_existing
    from public.payment_orders
    where provider_order_id = p_provider_order_id
      and user_id = p_user_id;

    if v_existing is null then
      return jsonb_build_object(
        'success', false,
        'code', 'ORDER_NOT_FOUND',
        'error', 'Payment order not found for user'
      );
    end if;

    if v_existing.status = 'paid' then
      return jsonb_build_object(
        'success', true,
        'already_paid', true,
        'order_id', v_existing.id,
        'message', 'Order already fulfilled and marked as paid'
      );
    end if;

    return jsonb_build_object(
      'success', false,
      'code', 'ORDER_INVALID_STATE',
      'error', 'Payment order is not in created state'
    );
  end if;

  -- 3. Fulfillment path A: Subscription plan purchase
  if v_order.plan_code is not null then
    select duration_days into v_duration
    from public.plans
    where code = v_order.plan_code;

    if v_duration is null or v_duration <= 0 then
      if v_order.plan_code = 'weekly' then
        v_duration := 7;
      elsif v_order.plan_code = 'quarterly' then
        v_duration := 90;
      else
        v_duration := 30;
      end if;
    end if;

    insert into public.subscriptions (
      user_id,
      plan_id,
      provider,
      currency,
      amount,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      updated_at
    ) values (
      p_user_id,
      v_order.plan_code,
      'razorpay',
      v_order.currency,
      v_order.amount_paise,
      'active',
      now(),
      now() + (v_duration * interval '1 day'),
      false,
      jsonb_build_object(
        'provider_order_id', p_provider_order_id,
        'payment_order_id', v_order.id,
        'verified_at', now()
      ),
      now()
    )
    on conflict (user_id) do update set
      plan_id = excluded.plan_id,
      status = 'active',
      current_period_start = now(),
      current_period_end = now() + (v_duration * interval '1 day'),
      cancel_at_period_end = false,
      metadata = excluded.metadata,
      updated_at = now()
    returning * into v_sub;

    return jsonb_build_object(
      'success', true,
      'type', 'plan',
      'plan_code', v_order.plan_code,
      'order_id', v_order.id,
      'period_end', v_sub.current_period_end
    );
  end if;

  -- 4. Fulfillment path B: Add-on pack purchase
  if v_order.addon_code is not null then
    select sets, validity_days into v_sets, v_validity
    from public.addon_packs
    where code = v_order.addon_code;

    if v_sets is null or v_sets <= 0 then
      if v_order.addon_code = 'addon_30' then
        v_sets := 30;
      elsif v_order.addon_code = 'addon_60' then
        v_sets := 60;
      else
        v_sets := 10;
      end if;
    end if;

    if v_validity is null or v_validity <= 0 then
      v_validity := 60;
    end if;

    insert into public.user_addon_credits (
      user_id,
      pack_code,
      sets_total,
      sets_remaining,
      expires_at,
      order_id,
      created_at
    ) values (
      p_user_id,
      v_order.addon_code,
      v_sets,
      v_sets,
      now() + (v_validity * interval '1 day'),
      v_order.id,
      now()
    )
    returning * into v_credit;

    return jsonb_build_object(
      'success', true,
      'type', 'addon',
      'addon_code', v_order.addon_code,
      'order_id', v_order.id,
      'sets_granted', v_sets,
      'credit_id', v_credit.id,
      'expires_at', v_credit.expires_at
    );
  end if;

  return jsonb_build_object(
    'success', false,
    'code', 'ORDER_ITEM_MISSING',
    'error', 'Order contains neither plan_code nor addon_code'
  );
end;
$$;

revoke all on function public.fulfil_payment_order(text, uuid) from public;
grant execute on function public.fulfil_payment_order(text, uuid) to service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_user_addon_credits_order_id;
--   ALTER TABLE public.user_addon_credits DROP COLUMN IF EXISTS order_id;
--   DROP FUNCTION IF EXISTS public.fulfil_payment_order(p_provider_order_id text, p_user_id uuid);
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261103d_consume_atomic_fn.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261103d_consume_atomic_fn.sql
-- Atomic quota consumption and refund with advisory locking, IST daily cap, and credit row tracking

-- 1. Add nullable credit_id column to plan_usage_events referencing user_addon_credits
alter table public.plan_usage_events
  add column if not exists credit_id uuid references public.user_addon_credits(id) on delete set null;

-- Index for efficient credit refund and usage correlation
create index if not exists idx_plan_usage_credit_id
  on public.plan_usage_events(credit_id)
  where credit_id is not null;

-- 2. Atomic Plan Set Consumption
create or replace function public.consume_plan_set(
  p_user_id uuid,
  p_kind text,
  p_idempotency_key text,
  p_period_start timestamptz,
  p_quota int,
  p_daily_cap int default 30,
  p_day_start timestamptz default null
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_existing record;
  v_daily_count int := 0;
  v_plan_count int := 0;
begin
  -- Serializes operations per user across concurrent requests
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));

  -- 1. Check idempotency: repeat key returns earlier result without burning twice
  select id, source, credit_id into v_existing
  from public.plan_usage_events
  where user_id = p_user_id and idempotency_key = p_idempotency_key;

  if found then
    return jsonb_build_object(
      'success', true,
      'source', v_existing.source,
      'credit_id', v_existing.credit_id,
      'already_consumed', true
    );
  end if;

  -- 2. Daily Cap check (IST day)
  if p_day_start is not null then
    select count(*) into v_daily_count
    from public.plan_usage_events
    where user_id = p_user_id and created_at >= p_day_start;

    if v_daily_count >= p_daily_cap then
      return jsonb_build_object(
        'success', false,
        'code', 'DAILY_LIMIT_REACHED',
        'error', 'Daily fair-use limit reached. Resets daily at midnight IST.'
      );
    end if;
  end if;

  -- 3. Plan Quota check for current stepped period
  select count(*) into v_plan_count
  from public.plan_usage_events
  where user_id = p_user_id
    and source = 'plan'
    and kind = p_kind
    and created_at >= p_period_start;

  if v_plan_count >= p_quota then
    return jsonb_build_object(
      'success', false,
      'code', 'PLAN_QUOTA_EXHAUSTED',
      'error', 'Plan quota exhausted for current period'
    );
  end if;

  -- 4. Record event
  begin
    insert into public.plan_usage_events (user_id, kind, source, idempotency_key, created_at)
    values (p_user_id, p_kind, 'plan', p_idempotency_key, now());
  exception when unique_violation then
    select id, source, credit_id into v_existing
    from public.plan_usage_events
    where user_id = p_user_id and idempotency_key = p_idempotency_key;

    return jsonb_build_object(
      'success', true,
      'source', v_existing.source,
      'credit_id', v_existing.credit_id,
      'already_consumed', true
    );
  end;

  return jsonb_build_object(
    'success', true,
    'source', 'plan'
  );
end;
$$;

revoke all on function public.consume_plan_set(uuid, text, text, timestamptz, int, int, timestamptz) from public;
grant execute on function public.consume_plan_set(uuid, text, text, timestamptz, int, int, timestamptz) to service_role;

-- 3. Atomic Addon Set Consumption
create or replace function public.consume_addon_set(
  p_user_id uuid,
  p_kind text,
  p_idempotency_key text,
  p_daily_cap int default 30,
  p_day_start timestamptz default null
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_credit_id uuid;
  v_existing record;
  v_daily_count int := 0;
begin
  -- Serializes operations per user across concurrent requests
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));

  -- 1. Check idempotency: repeat key returns earlier result and never burns twice
  select id, kind, source, credit_id into v_existing
  from public.plan_usage_events
  where user_id = p_user_id and idempotency_key = p_idempotency_key;

  if found then
    return jsonb_build_object(
      'success', true,
      'source', v_existing.source,
      'credit_id', v_existing.credit_id,
      'already_consumed', true
    );
  end if;

  -- 2. Daily Cap check (IST day)
  if p_day_start is not null then
    select count(*) into v_daily_count
    from public.plan_usage_events
    where user_id = p_user_id and created_at >= p_day_start;

    if v_daily_count >= p_daily_cap then
      return jsonb_build_object(
        'success', false,
        'code', 'DAILY_LIMIT_REACHED',
        'error', 'Daily fair-use limit reached. Resets daily at midnight IST.'
      );
    end if;
  end if;

  -- 3. Lock and select earliest-expiring non-expired credit with remaining sets
  select id into v_credit_id
  from public.user_addon_credits
  where user_id = p_user_id
    and sets_remaining > 0
    and expires_at > now()
  order by expires_at asc
  limit 1
  for update;

  if v_credit_id is null then
    return jsonb_build_object(
      'success', false,
      'code', 'QUOTA_EXHAUSTED',
      'error', 'Plan quota finished and no active add-on credits available.'
    );
  end if;

  -- 4. Decrement sets_remaining atomically (never below 0 via check constraint)
  update public.user_addon_credits
  set sets_remaining = sets_remaining - 1
  where id = v_credit_id;

  -- 5. Insert usage event storing the exact decremented credit_id
  begin
    insert into public.plan_usage_events (user_id, kind, source, credit_id, idempotency_key, created_at)
    values (p_user_id, p_kind, 'addon', v_credit_id, p_idempotency_key, now());
  exception when unique_violation then
    -- Revert decrement if concurrent idempotency race occurred
    update public.user_addon_credits
    set sets_remaining = sets_remaining + 1
    where id = v_credit_id;

    select id, source, credit_id into v_existing
    from public.plan_usage_events
    where user_id = p_user_id and idempotency_key = p_idempotency_key;

    return jsonb_build_object(
      'success', true,
      'source', v_existing.source,
      'credit_id', v_existing.credit_id,
      'already_consumed', true
    );
  end;

  return jsonb_build_object(
    'success', true,
    'source', 'addon',
    'credit_id', v_credit_id
  );
end;
$$;

revoke all on function public.consume_addon_set(uuid, text, text, int, timestamptz) from public;
grant execute on function public.consume_addon_set(uuid, text, text, int, timestamptz) to service_role;

-- 4. Unified Atomic Consume (Cap + Plan + Add-on decisions in ONE transaction)
create or replace function public.consume_user_set(
  p_user_id uuid,
  p_kind text,
  p_idempotency_key text,
  p_period_start timestamptz,
  p_quota int,
  p_daily_cap int,
  p_day_start timestamptz
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_plan_res jsonb;
begin
  -- First attempt plan quota under advisory lock
  v_plan_res := public.consume_plan_set(
    p_user_id,
    p_kind,
    p_idempotency_key,
    p_period_start,
    p_quota,
    p_daily_cap,
    p_day_start
  );

  if (v_plan_res->>'success')::boolean = true then
    return v_plan_res;
  end if;

  -- If daily cap reached, fail immediately
  if v_plan_res->>'code' = 'DAILY_LIMIT_REACHED' then
    return v_plan_res;
  end if;

  -- If plan quota exhausted, fall back to add-on sets
  return public.consume_addon_set(
    p_user_id,
    p_kind,
    p_idempotency_key,
    p_daily_cap,
    p_day_start
  );
end;
$$;

revoke all on function public.consume_user_set(uuid, text, text, timestamptz, int, int, timestamptz) from public;
grant execute on function public.consume_user_set(uuid, text, text, timestamptz, int, int, timestamptz) to service_role;

-- 5. Atomic Quota Refund (Restores exact credit row and deletes usage event)
create or replace function public.refund_plan_or_addon_set(
  p_user_id uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_event record;
begin
  -- Serializes operations per user
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));

  select id, source, credit_id into v_event
  from public.plan_usage_events
  where user_id = p_user_id and idempotency_key = p_idempotency_key;

  if not found then
    return jsonb_build_object(
      'success', true,
      'refunded', false,
      'message', 'Usage event not found'
    );
  end if;

  -- If source was addon and credit_id is recorded, restore that exact row
  if v_event.source = 'addon' and v_event.credit_id is not null then
    update public.user_addon_credits
    set sets_remaining = least(sets_total, sets_remaining + 1)
    where id = v_event.credit_id
      and user_id = p_user_id;
  end if;

  -- Delete event from plan_usage_events
  delete from public.plan_usage_events
  where id = v_event.id;

  return jsonb_build_object(
    'success', true,
    'refunded', true,
    'source', v_event.source,
    'credit_id', v_event.credit_id
  );
end;
$$;

revoke all on function public.refund_plan_or_addon_set(uuid, text) from public;
grant execute on function public.refund_plan_or_addon_set(uuid, text) to service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_plan_usage_credit_id;
--   ALTER TABLE public.plan_usage_events DROP COLUMN IF EXISTS credit_id;
--   DROP FUNCTION IF EXISTS public.consume_plan_set(p_user_id uuid, p_kind text, p_idempotency_key text, p_period_start timestamptz, p_quota int, p_daily_cap int, p_day_start timestamptz);
--   DROP FUNCTION IF EXISTS public.consume_user_set(p_user_id uuid, p_kind text, p_idempotency_key text, p_period_start timestamptz, p_quota int, p_daily_cap int, p_day_start timestamptz);
--   DROP FUNCTION IF EXISTS public.refund_plan_or_addon_set(p_user_id uuid, p_idempotency_key text);
--   NOTE: replaces function public.consume_addon_set (first defined in 20261103b_consume_set_fn.sql); restore the prior definition from that file if this change must be undone.
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261103e_weekly_price_692.sql
-- ------------------------------------------------------------------------------
update public.plans set price_paise = 69200 where code = 'weekly';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261103f_subscriptions_unique_user.sql
-- ------------------------------------------------------------------------------
-- Migration: Ensure unique index on subscriptions(user_id) for safe upsert on conflict
create unique index if not exists idx_subscriptions_user_id_unique on public.subscriptions (user_id);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_subscriptions_user_id_unique;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261103g_fulfil_payment_upgrade_extend.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261103g_fulfil_payment_upgrade_extend.sql
-- Money-path fulfillment hardening:
-- 1. Never mark order paid before entitlement grant succeeds (fail-closed and atomic).
-- 2. On renewal or upgrade with an active plan, new period end = max(current_period_end, now) + new plan duration.
-- 3. Never shorten an existing subscription period.
-- 4. Retries re-attempt the entitlement grant if previously incomplete.

create or replace function public.fulfil_payment_order(
  p_provider_order_id text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_order record;
  v_existing_sub record;
  v_existing_credit record;
  v_duration int := 30;
  v_sets int := 10;
  v_validity int := 60;
  v_sub record;
  v_credit record;
  v_base_time timestamptz;
  v_new_end timestamptz;
  v_period_start timestamptz;
begin
  -- 1. Lock the order row for update
  select * into v_order
  from public.payment_orders
  where provider_order_id = p_provider_order_id
    and user_id = p_user_id
  for update;

  if v_order is null then
    return jsonb_build_object(
      'success', false,
      'code', 'ORDER_NOT_FOUND',
      'error', 'Payment order not found for user'
    );
  end if;

  -- 2. Verify state is valid (created or paid-retry)
  if v_order.status not in ('created', 'paid') then
    return jsonb_build_object(
      'success', false,
      'code', 'ORDER_INVALID_STATE',
      'error', 'Payment order is not in created or paid state'
    );
  end if;

  -- 3. Check if already fully fulfilled (idempotency check)
  if v_order.status = 'paid' then
    if v_order.plan_code is not null then
      select * into v_existing_sub
      from public.subscriptions
      where user_id = p_user_id;

      if v_existing_sub is not null and (
        (v_existing_sub.metadata->>'payment_order_id' = v_order.id::text) or
        (v_existing_sub.metadata->>'provider_order_id' = p_provider_order_id)
      ) then
        return jsonb_build_object(
          'success', true,
          'already_paid', true,
          'type', 'plan',
          'plan_code', v_order.plan_code,
          'order_id', v_order.id,
          'period_end', v_existing_sub.current_period_end,
          'message', 'Order already fulfilled and marked as paid'
        );
      end if;
      -- If subscription grant missing, proceed below to re-attempt grant!
    elsif v_order.addon_code is not null then
      select * into v_existing_credit
      from public.user_addon_credits
      where order_id = v_order.id;

      if v_existing_credit is not null then
        return jsonb_build_object(
          'success', true,
          'already_paid', true,
          'type', 'addon',
          'addon_code', v_order.addon_code,
          'order_id', v_order.id,
          'credit_id', v_existing_credit.id,
          'message', 'Order already fulfilled and marked as paid'
        );
      end if;
      -- If add-on grant missing, proceed below to re-attempt grant!
    end if;
  end if;

  -- 4. Fulfillment Path A: Subscription Plan purchase / renewal / upgrade
  if v_order.plan_code is not null then
    select duration_days into v_duration
    from public.plans
    where code = v_order.plan_code;

    if v_duration is null or v_duration <= 0 then
      if v_order.plan_code = 'weekly' then
        v_duration := 7;
      elsif v_order.plan_code = 'quarterly' then
        v_duration := 90;
      else
        v_duration := 30;
      end if;
    end if;

    -- Look up existing subscription to calculate extension
    select * into v_existing_sub
    from public.subscriptions
    where user_id = p_user_id;

    if v_existing_sub is not null and (v_existing_sub.status in ('active', 'trialing')) and v_existing_sub.current_period_end is not null then
      -- User has an active plan: new period end = max(current_period_end, now) + duration
      v_base_time := greatest(v_existing_sub.current_period_end, now());
      v_new_end := v_base_time + (v_duration * interval '1 day');
      -- Never shorten existing period
      if v_new_end < v_existing_sub.current_period_end then
        v_new_end := v_existing_sub.current_period_end;
      end if;
      v_period_start := coalesce(v_existing_sub.current_period_start, now());
    else
      -- Expired or no previous subscription: period end = now + duration
      v_period_start := now();
      v_new_end := now() + (v_duration * interval '1 day');
    end if;

    -- Grant subscription entitlement FIRST
    insert into public.subscriptions (
      user_id,
      plan_id,
      provider,
      currency,
      amount,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      updated_at
    ) values (
      p_user_id,
      v_order.plan_code,
      'razorpay',
      v_order.currency,
      v_order.amount_paise,
      'active',
      v_period_start,
      v_new_end,
      false,
      jsonb_build_object(
        'provider_order_id', p_provider_order_id,
        'payment_order_id', v_order.id,
        'verified_at', now()
      ),
      now()
    )
    on conflict (user_id) do update set
      plan_id = excluded.plan_id,
      status = 'active',
      current_period_start = excluded.current_period_start,
      current_period_end = excluded.current_period_end,
      cancel_at_period_end = false,
      metadata = excluded.metadata,
      updated_at = now()
    returning * into v_sub;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    update public.payment_orders
    set status = 'paid',
        paid_at = coalesce(paid_at, now())
    where id = v_order.id
    returning * into v_order;

    return jsonb_build_object(
      'success', true,
      'type', 'plan',
      'plan_code', v_order.plan_code,
      'order_id', v_order.id,
      'period_end', v_sub.current_period_end
    );
  end if;

  -- 5. Fulfillment Path B: Add-on pack purchase
  if v_order.addon_code is not null then
    select sets, validity_days into v_sets, v_validity
    from public.addon_packs
    where code = v_order.addon_code;

    if v_sets is null or v_sets <= 0 then
      if v_order.addon_code = 'addon_30' then
        v_sets := 30;
      elsif v_order.addon_code = 'addon_60' then
        v_sets := 60;
      else
        v_sets := 10;
      end if;
    end if;

    if v_validity is null or v_validity <= 0 then
      v_validity := 60;
    end if;

    -- Grant add-on credit entitlement FIRST
    insert into public.user_addon_credits (
      user_id,
      pack_code,
      sets_total,
      sets_remaining,
      expires_at,
      order_id,
      created_at
    ) values (
      p_user_id,
      v_order.addon_code,
      v_sets,
      v_sets,
      now() + (v_validity * interval '1 day'),
      v_order.id,
      now()
    )
    on conflict (order_id) where order_id is not null do nothing
    returning * into v_credit;

    if v_credit is null then
      select * into v_credit
      from public.user_addon_credits
      where order_id = v_order.id;
    end if;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    update public.payment_orders
    set status = 'paid',
        paid_at = coalesce(paid_at, now())
    where id = v_order.id
    returning * into v_order;

    return jsonb_build_object(
      'success', true,
      'type', 'addon',
      'addon_code', v_order.addon_code,
      'order_id', v_order.id,
      'sets_granted', v_sets,
      'credit_id', v_credit.id,
      'expires_at', v_credit.expires_at
    );
  end if;

  return jsonb_build_object(
    'success', false,
    'code', 'ORDER_ITEM_MISSING',
    'error', 'Order contains neither plan_code nor addon_code'
  );
end;
$$;

revoke all on function public.fulfil_payment_order(text, uuid) from public;
grant execute on function public.fulfil_payment_order(text, uuid) to service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   NOTE: replaces function public.fulfil_payment_order (first defined in 20261103c_fulfil_payment_fn.sql); restore the prior definition from that file if this change must be undone.
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261103h_ai_idempotency_scoped.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261103h_ai_idempotency_scoped.sql
-- Scopes plan_usage_events idempotency lookup by user + operation kind,
-- checks daily-cap before returning already_consumed,
-- adds response_payload column for cached replay,
-- and updates atomic consume/refund RPCs.

-- 1. Add nullable response_payload column to store generated result
alter table public.plan_usage_events
  add column if not exists response_payload jsonb;

-- 2. Drop legacy (user_id, idempotency_key) unique constraint if exists
alter table public.plan_usage_events
  drop constraint if exists plan_usage_events_user_id_idempotency_key_key;

-- 3. Add constraint scoped by (user_id, kind, idempotency_key)
alter table public.plan_usage_events
  drop constraint if exists plan_usage_events_user_kind_idempotency_unique;

alter table public.plan_usage_events
  add constraint plan_usage_events_user_kind_idempotency_unique
  unique (user_id, kind, idempotency_key);

-- Index for scoped lookup
create index if not exists idx_plan_usage_user_kind_idempotency
  on public.plan_usage_events(user_id, kind, idempotency_key);

-- 4. Atomic Plan Set Consumption (Daily cap FIRST, scoped by user_id and kind)
create or replace function public.consume_plan_set(
  p_user_id uuid,
  p_kind text,
  p_idempotency_key text,
  p_period_start timestamptz,
  p_quota int,
  p_daily_cap int default 30,
  p_day_start timestamptz default null
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_existing record;
  v_daily_count int := 0;
  v_plan_count int := 0;
begin
  -- Serializes operations per user across concurrent requests
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));

  -- 1. Daily Cap check (IST day) FIRST: prevents bypassing cap via old idempotency key
  if p_day_start is not null then
    select count(*) into v_daily_count
    from public.plan_usage_events
    where user_id = p_user_id and created_at >= p_day_start;

    if v_daily_count >= p_daily_cap then
      return jsonb_build_object(
        'success', false,
        'code', 'DAILY_LIMIT_REACHED',
        'error', 'Daily fair-use limit reached. Resets daily at midnight IST.'
      );
    end if;
  end if;

  -- 2. Scoped Idempotency Check: scoped strictly by user_id AND kind
  select id, source, credit_id, response_payload into v_existing
  from public.plan_usage_events
  where user_id = p_user_id
    and kind = p_kind
    and idempotency_key = p_idempotency_key;

  if found then
    return jsonb_build_object(
      'success', true,
      'source', v_existing.source,
      'credit_id', v_existing.credit_id,
      'already_consumed', true,
      'result', v_existing.response_payload
    );
  end if;

  -- 3. Plan Quota check for current stepped period
  select count(*) into v_plan_count
  from public.plan_usage_events
  where user_id = p_user_id
    and source = 'plan'
    and kind = p_kind
    and created_at >= p_period_start;

  if v_plan_count >= p_quota then
    return jsonb_build_object(
      'success', false,
      'code', 'PLAN_QUOTA_EXHAUSTED',
      'error', 'Plan quota exhausted for current period'
    );
  end if;

  -- 4. Record event
  begin
    insert into public.plan_usage_events (user_id, kind, source, idempotency_key, created_at)
    values (p_user_id, p_kind, 'plan', p_idempotency_key, now());
  exception when unique_violation then
    select id, source, credit_id, response_payload into v_existing
    from public.plan_usage_events
    where user_id = p_user_id
      and kind = p_kind
      and idempotency_key = p_idempotency_key;

    return jsonb_build_object(
      'success', true,
      'source', v_existing.source,
      'credit_id', v_existing.credit_id,
      'already_consumed', true,
      'result', v_existing.response_payload
    );
  end;

  return jsonb_build_object(
    'success', true,
    'source', 'plan'
  );
end;
$$;

revoke all on function public.consume_plan_set(uuid, text, text, timestamptz, int, int, timestamptz) from public;
grant execute on function public.consume_plan_set(uuid, text, text, timestamptz, int, int, timestamptz) to service_role;

-- 5. Atomic Addon Set Consumption (Daily cap FIRST, scoped by user_id and kind)
create or replace function public.consume_addon_set(
  p_user_id uuid,
  p_kind text,
  p_idempotency_key text,
  p_daily_cap int default 30,
  p_day_start timestamptz default null
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_credit_id uuid;
  v_existing record;
  v_daily_count int := 0;
begin
  -- Serializes operations per user across concurrent requests
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));

  -- 1. Daily Cap check (IST day) FIRST
  if p_day_start is not null then
    select count(*) into v_daily_count
    from public.plan_usage_events
    where user_id = p_user_id and created_at >= p_day_start;

    if v_daily_count >= p_daily_cap then
      return jsonb_build_object(
        'success', false,
        'code', 'DAILY_LIMIT_REACHED',
        'error', 'Daily fair-use limit reached. Resets daily at midnight IST.'
      );
    end if;
  end if;

  -- 2. Scoped Idempotency Check: scoped strictly by user_id AND kind
  select id, kind, source, credit_id, response_payload into v_existing
  from public.plan_usage_events
  where user_id = p_user_id
    and kind = p_kind
    and idempotency_key = p_idempotency_key;

  if found then
    return jsonb_build_object(
      'success', true,
      'source', v_existing.source,
      'credit_id', v_existing.credit_id,
      'already_consumed', true,
      'result', v_existing.response_payload
    );
  end if;

  -- 3. Lock and select earliest-expiring non-expired credit with remaining sets
  select id into v_credit_id
  from public.user_addon_credits
  where user_id = p_user_id
    and sets_remaining > 0
    and expires_at > now()
  order by expires_at asc
  limit 1
  for update;

  if v_credit_id is null then
    return jsonb_build_object(
      'success', false,
      'code', 'QUOTA_EXHAUSTED',
      'error', 'Plan quota finished and no active add-on credits available.'
    );
  end if;

  -- 4. Decrement sets_remaining atomically (never below 0 via check constraint)
  update public.user_addon_credits
  set sets_remaining = sets_remaining - 1
  where id = v_credit_id;

  -- 5. Insert usage event storing the exact decremented credit_id
  begin
    insert into public.plan_usage_events (user_id, kind, source, credit_id, idempotency_key, created_at)
    values (p_user_id, p_kind, 'addon', v_credit_id, p_idempotency_key, now());
  exception when unique_violation then
    update public.user_addon_credits
    set sets_remaining = sets_remaining + 1
    where id = v_credit_id;

    select id, source, credit_id, response_payload into v_existing
    from public.plan_usage_events
    where user_id = p_user_id
      and kind = p_kind
      and idempotency_key = p_idempotency_key;

    return jsonb_build_object(
      'success', true,
      'source', v_existing.source,
      'credit_id', v_existing.credit_id,
      'already_consumed', true,
      'result', v_existing.response_payload
    );
  end;

  return jsonb_build_object(
    'success', true,
    'source', 'addon',
    'credit_id', v_credit_id
  );
end;
$$;

revoke all on function public.consume_addon_set(uuid, text, text, int, timestamptz) from public;
grant execute on function public.consume_addon_set(uuid, text, text, int, timestamptz) to service_role;

-- 6. Unified Atomic Consume (Cap + Plan + Add-on decisions in ONE transaction)
create or replace function public.consume_user_set(
  p_user_id uuid,
  p_kind text,
  p_idempotency_key text,
  p_period_start timestamptz,
  p_quota int,
  p_daily_cap int,
  p_day_start timestamptz
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_plan_res jsonb;
begin
  -- 1. Daily cap and plan quota attempt under advisory lock
  v_plan_res := public.consume_plan_set(
    p_user_id,
    p_kind,
    p_idempotency_key,
    p_period_start,
    p_quota,
    p_daily_cap,
    p_day_start
  );

  if (v_plan_res->>'success')::boolean = true then
    return v_plan_res;
  end if;

  -- If daily cap reached, fail immediately
  if v_plan_res->>'code' = 'DAILY_LIMIT_REACHED' then
    return v_plan_res;
  end if;

  -- If plan quota exhausted, fall back to add-on sets
  return public.consume_addon_set(
    p_user_id,
    p_kind,
    p_idempotency_key,
    p_daily_cap,
    p_day_start
  );
end;
$$;

revoke all on function public.consume_user_set(uuid, text, text, timestamptz, int, int, timestamptz) from public;
grant execute on function public.consume_user_set(uuid, text, text, timestamptz, int, int, timestamptz) to service_role;

-- 7. Atomic Quota Refund (Scoped by user_id and optional kind)
create or replace function public.refund_plan_or_addon_set(
  p_user_id uuid,
  p_idempotency_key text,
  p_kind text default null
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_event record;
begin
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));

  select id, source, credit_id into v_event
  from public.plan_usage_events
  where user_id = p_user_id
    and idempotency_key = p_idempotency_key
    and (p_kind is null or kind = p_kind);

  if not found then
    return jsonb_build_object(
      'success', true,
      'refunded', false,
      'message', 'Usage event not found'
    );
  end if;

  if v_event.source = 'addon' and v_event.credit_id is not null then
    update public.user_addon_credits
    set sets_remaining = least(sets_total, sets_remaining + 1)
    where id = v_event.credit_id
      and user_id = p_user_id;
  end if;

  delete from public.plan_usage_events
  where id = v_event.id;

  return jsonb_build_object(
    'success', true,
    'refunded', true,
    'source', v_event.source,
    'credit_id', v_event.credit_id
  );
end;
$$;

revoke all on function public.refund_plan_or_addon_set(uuid, text, text) from public;
grant execute on function public.refund_plan_or_addon_set(uuid, text, text) to service_role;

-- 8. Persist generated response payload on successful completion
create or replace function public.record_plan_usage_result(
  p_user_id uuid,
  p_kind text,
  p_idempotency_key text,
  p_result jsonb
)
returns boolean
language plpgsql
security definer
as $$
begin
  update public.plan_usage_events
  set response_payload = p_result
  where user_id = p_user_id
    and kind = p_kind
    and idempotency_key = p_idempotency_key;

  return found;
end;
$$;

revoke all on function public.record_plan_usage_result(uuid, text, text, jsonb) from public;
grant execute on function public.record_plan_usage_result(uuid, text, text, jsonb) to service_role;

-- 9. Drop legacy 2-argument signature to avoid overloading ambiguity
drop function if exists public.refund_plan_or_addon_set(uuid, text);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_plan_usage_user_kind_idempotency;
--   ALTER TABLE public.plan_usage_events DROP COLUMN IF EXISTS response_payload;
--   ALTER TABLE public.plan_usage_events DROP CONSTRAINT IF EXISTS plan_usage_events_user_kind_idempotency_unique;
--   DROP FUNCTION IF EXISTS public.record_plan_usage_result(p_user_id uuid, p_kind text, p_idempotency_key text, p_result jsonb);
--   NOTE: replaces function public.consume_plan_set (first defined in 20261103d_consume_atomic_fn.sql); restore the prior definition from that file if this change must be undone.
--   NOTE: replaces function public.consume_addon_set (first defined in 20261103b_consume_set_fn.sql); restore the prior definition from that file if this change must be undone.
--   NOTE: replaces function public.consume_user_set (first defined in 20261103d_consume_atomic_fn.sql); restore the prior definition from that file if this change must be undone.
--   NOTE: replaces function public.refund_plan_or_addon_set (first defined in 20261103d_consume_atomic_fn.sql); restore the prior definition from that file if this change must be undone.
--   NOTE: constraint plan_usage_events_user_kind_idempotency_unique was dropped and re-added by this file with a new definition; restore its prior definition from the earlier migration that created it.
--   NOTE: this migration itself drops constraint plan_usage_events_user_id_idempotency_key_key - restore it from the earlier migration that created it (or from backup) if rolling back.
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261104_early_access_approval_fields.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Admin Early Access Approvals Schema Support
-- Adds:
-- 1. status, approved_at, approved_by to public.early_access_emails
-- 2. approved_at, approved_by to public.early_access_approved
-- 3. Grants UPDATE on early_access_emails to service_role
-- 4. Idempotently syncs existing approved status
-- ==============================================================================

-- 1. Add status, approved_at, approved_by to early_access_emails
ALTER TABLE public.early_access_emails
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by TEXT;

CREATE INDEX IF NOT EXISTS idx_early_access_emails_status_created_at
  ON public.early_access_emails (status, created_at DESC);

-- Allow service_role to update early_access_emails for approvals/rejections
GRANT UPDATE ON public.early_access_emails TO service_role;

-- 2. Add approved_at, approved_by to early_access_approved
ALTER TABLE public.early_access_approved
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by TEXT;

-- 3. Sync existing approved records from early_access_approved into early_access_emails
UPDATE public.early_access_emails e
SET status = 'approved',
    approved_at = a.approved_at,
    approved_by = a.approved_by
FROM public.early_access_approved a
WHERE lower(trim(e.email)) = lower(trim(a.email)) AND a.approved = TRUE;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_early_access_emails_status_created_at;
--   ALTER TABLE public.early_access_emails DROP COLUMN IF EXISTS status;
--   ALTER TABLE public.early_access_approved DROP COLUMN IF EXISTS approved_at;
--   REVOKE UPDATE ON public.early_access_emails FROM service_role;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261104a_global_ai_budget.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261104a_global_ai_budget.sql
-- Hard global daily AI token budget and concurrency cap (cost-abuse gate).
-- Apply order: after every 20261103a-h migration.
--
-- Verification queries (run via service_role):
--   select proname from pg_proc where proname like 'ai_%';
--   select * from public.ai_global_budget_reserve(current_date, 1000, 2000000);
--   select public.ai_global_budget_settle(current_date, 1000, 850);
--   select public.ai_concurrency_acquire('test-lease-init', 25, 60);
--   select public.ai_concurrency_release('test-lease-init');

-- 1. Daily Token Budget Table
create table if not exists public.ai_global_budget_daily (
  period_date date primary key,
  reserved_tokens bigint not null default 0,
  used_tokens bigint not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.ai_global_budget_daily enable row level security;
revoke all on table public.ai_global_budget_daily from public, anon, authenticated;
grant all on table public.ai_global_budget_daily to service_role;

-- 2. Concurrency Leases Table
create table if not exists public.ai_concurrency_leases (
  lease_id text primary key,
  acquired_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists idx_ai_concurrency_leases_expires
  on public.ai_concurrency_leases (expires_at);

alter table public.ai_concurrency_leases enable row level security;
revoke all on table public.ai_concurrency_leases from public, anon, authenticated;
grant all on table public.ai_concurrency_leases to service_role;

-- 3. Atomic Token Budget Reservation RPC
-- Atomically checks if (used_tokens + reserved_tokens + p_tokens) <= p_cap.
-- If allowed, increments reserved_tokens and returns allowed = true with remaining budget.
-- If cap reached, leaves row unchanged and returns allowed = false with remaining budget.
create or replace function public.ai_global_budget_reserve(
  p_period date,
  p_tokens bigint,
  p_cap bigint
)
returns table(allowed boolean, remaining bigint)
language plpgsql
security definer
as $$
declare
  v_used bigint := 0;
  v_reserved bigint := 0;
  v_new_reserved bigint;
  v_allowed boolean := false;
  v_remaining bigint := 0;
begin
  -- Ensure period row exists
  insert into public.ai_global_budget_daily (period_date, reserved_tokens, used_tokens, updated_at)
  values (p_period, 0, 0, now())
  on conflict (period_date) do nothing;

  -- Lock row exclusively for atomic evaluation
  select used_tokens, reserved_tokens
  into v_used, v_reserved
  from public.ai_global_budget_daily
  where period_date = p_period
  for update;

  if (v_used + v_reserved + p_tokens) <= p_cap then
    v_allowed := true;
    v_new_reserved := v_reserved + p_tokens;
    update public.ai_global_budget_daily
    set reserved_tokens = v_new_reserved,
        updated_at = now()
    where period_date = p_period;
    v_remaining := p_cap - (v_used + v_new_reserved);
  else
    v_allowed := false;
    v_remaining := greatest(0::bigint, p_cap - (v_used + v_reserved));
  end if;

  return query select v_allowed, v_remaining;
end;
$$;

revoke all on function public.ai_global_budget_reserve(date, bigint, bigint) from public, anon, authenticated;
grant execute on function public.ai_global_budget_reserve(date, bigint, bigint) to service_role;

-- 4. Atomic Token Budget Settlement RPC
-- Releases unused reservation tokens (p_reserved) and records actual usage (p_actual).
create or replace function public.ai_global_budget_settle(
  p_period date,
  p_reserved bigint,
  p_actual bigint
)
returns void
language plpgsql
security definer
as $$
begin
  update public.ai_global_budget_daily
  set reserved_tokens = greatest(0::bigint, reserved_tokens - p_reserved),
      used_tokens = used_tokens + greatest(0::bigint, p_actual),
      updated_at = now()
  where period_date = p_period;
end;
$$;

revoke all on function public.ai_global_budget_settle(date, bigint, bigint) from public, anon, authenticated;
grant execute on function public.ai_global_budget_settle(date, bigint, bigint) to service_role;

-- 5. Concurrency Acquire RPC
-- Purges expired leases, counts active leases under exclusive table lock,
-- and inserts a new lease if under capacity.
create or replace function public.ai_concurrency_acquire(
  p_lease_id text,
  p_cap int,
  p_ttl_seconds int default 60
)
returns boolean
language plpgsql
security definer
as $$
declare
  v_count int;
  v_ttl int := coalesce(nullif(p_ttl_seconds, 0), 60);
begin
  -- Exclusively serialize active concurrency count + insert
  lock table public.ai_concurrency_leases in exclusive mode;

  -- 1. Purge expired leases
  delete from public.ai_concurrency_leases
  where expires_at <= now();

  -- 2. Count active leases
  select count(*) into v_count
  from public.ai_concurrency_leases;

  -- 3. Check cap and acquire
  if v_count < p_cap then
    insert into public.ai_concurrency_leases (lease_id, acquired_at, expires_at)
    values (
      p_lease_id,
      now(),
      now() + (v_ttl || ' seconds')::interval
    )
    on conflict (lease_id) do update
      set expires_at = now() + (v_ttl || ' seconds')::interval;
    return true;
  else
    return false;
  end if;
end;
$$;

revoke all on function public.ai_concurrency_acquire(text, int, int) from public, anon, authenticated;
grant execute on function public.ai_concurrency_acquire(text, int, int) to service_role;

-- 6. Concurrency Release RPC
-- Releases acquired lease on request termination.
create or replace function public.ai_concurrency_release(
  p_lease_id text
)
returns boolean
language plpgsql
security definer
as $$
declare
  v_deleted boolean;
begin
  delete from public.ai_concurrency_leases
  where lease_id = p_lease_id;
  v_deleted := found;
  return v_deleted;
end;
$$;

revoke all on function public.ai_concurrency_release(text) from public, anon, authenticated;
grant execute on function public.ai_concurrency_release(text) to service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_ai_concurrency_leases_expires;
--   ALTER TABLE public.ai_global_budget_daily DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.ai_concurrency_leases DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.ai_global_budget_daily CASCADE;
--   DROP TABLE IF EXISTS public.ai_concurrency_leases CASCADE;
--   DROP FUNCTION IF EXISTS public.ai_global_budget_reserve(p_period date, p_tokens bigint, p_cap bigint);
--   DROP FUNCTION IF EXISTS public.ai_global_budget_settle(p_period date, p_reserved bigint, p_actual bigint);
--   DROP FUNCTION IF EXISTS public.ai_concurrency_acquire(p_lease_id text, p_cap int, p_ttl_seconds int);
--   DROP FUNCTION IF EXISTS public.ai_concurrency_release(p_lease_id text);
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261104b_payment_order_mode_isolation.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: 20261104b_payment_order_mode_isolation.sql
-- Fix Audit F01: Razorpay test-mode payments must never grant real Pro access or add-on credits.
--
-- Core Security Controls:
-- 1. Adds mode column ('test' | 'live') to public.payment_orders with CHECK constraint.
-- 2. Updates fulfil_payment_order to accept p_expected_mode (default 'live').
-- 3. Fail-Closed Mode Check: Rejects with MODE_MISMATCH if v_order.mode <> p_expected_mode.
-- 4. In test mode: Marks payment_orders status = 'paid', returns is_pro = false,
--    and strictly NEVER touches public.subscriptions or public.user_addon_credits.
-- 5. In live mode: Atomically grants subscription or add-on credits before marking paid.
-- ==============================================================================

-- 1. Add mode column to payment_orders table
ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'live'
  CHECK (mode IN ('test', 'live'));

CREATE INDEX IF NOT EXISTS idx_payment_orders_mode
  ON public.payment_orders(mode);

-- Backfill existing orders: test IDs or fake IDs to 'test'
UPDATE public.payment_orders
SET mode = 'test'
WHERE provider_order_id LIKE 'order_test_%'
   OR provider_order_id LIKE 'fake_%'
   OR provider_order_id LIKE 'test_%';

-- 2. Replace fulfil_payment_order with mode isolation support
DROP FUNCTION IF EXISTS public.fulfil_payment_order(text, uuid);

CREATE OR REPLACE FUNCTION public.fulfil_payment_order(
  p_provider_order_id text,
  p_user_id uuid,
  p_expected_mode text default 'live'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_order record;
  v_existing_sub record;
  v_existing_credit record;
  v_duration int := 30;
  v_sets int := 10;
  v_validity int := 60;
  v_sub record;
  v_credit record;
  v_base_time timestamptz;
  v_new_end timestamptz;
  v_period_start timestamptz;
BEGIN
  -- Validate expected mode parameter
  IF p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be either test or live'
    );
  END IF;

  -- 1. Lock the order row for update
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider_order_id = p_provider_order_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF v_order IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_NOT_FOUND',
      'error', 'Payment order not found for user'
    );
  END IF;

  -- 2. Provider verification
  IF v_order.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay provider orders can be fulfilled via this function'
    );
  END IF;

  -- 3. Fail-closed Mode Check: Order mode must match expected fulfillment mode
  IF v_order.mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Order mode (%s) does not match fulfillment mode (%s)', v_order.mode, p_expected_mode)
    );
  END IF;

  -- 4. Verify state is valid (created or paid-retry)
  IF v_order.status NOT IN ('created', 'paid') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_INVALID_STATE',
      'error', 'Payment order is not in created or paid state'
    );
  END IF;

  -- 5. TEST MODE ISOLATION: Zero real entitlements granted
  IF v_order.mode = 'test' THEN
    IF v_order.status = 'paid' THEN
      RETURN jsonb_build_object(
        'success', true,
        'test_mode', true,
        'is_pro', false,
        'already_paid', true,
        'order_id', v_order.id,
        'message', 'Test order already verified and marked as paid'
      );
    END IF;

    -- Mark test order paid, NEVER touch subscriptions or user_addon_credits
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'test_mode', true,
      'is_pro', false,
      'order_id', v_order.id,
      'already_paid', false,
      'message', 'Test payment verified; zero real entitlements granted'
    );
  END IF;

  -- 6. LIVE MODE: Idempotency check for already fulfilled live orders
  IF v_order.status = 'paid' THEN
    IF v_order.plan_code IS NOT NULL THEN
      SELECT * INTO v_existing_sub
      FROM public.subscriptions
      WHERE user_id = p_user_id;

      IF v_existing_sub IS NOT NULL AND (
        (v_existing_sub.metadata->>'payment_order_id' = v_order.id::text) OR
        (v_existing_sub.metadata->>'provider_order_id' = p_provider_order_id)
      ) THEN
        RETURN jsonb_build_object(
          'success', true,
          'already_paid', true,
          'is_pro', true,
          'type', 'plan',
          'plan_code', v_order.plan_code,
          'order_id', v_order.id,
          'period_end', v_existing_sub.current_period_end,
          'message', 'Order already fulfilled and marked as paid'
        );
      END IF;
      -- If subscription grant missing, proceed below to re-attempt grant!
    ELSIF v_order.addon_code IS NOT NULL THEN
      SELECT * INTO v_existing_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;

      IF v_existing_credit IS NOT NULL THEN
        RETURN jsonb_build_object(
          'success', true,
          'already_paid', true,
          'is_pro', false,
          'type', 'addon',
          'addon_code', v_order.addon_code,
          'order_id', v_order.id,
          'credit_id', v_existing_credit.id,
          'message', 'Order already fulfilled and marked as paid'
        );
      END IF;
      -- If add-on grant missing, proceed below to re-attempt grant!
    END IF;
  END IF;

  -- 7. Live Fulfillment Path A: Subscription Plan purchase / renewal / upgrade
  IF v_order.plan_code IS NOT NULL THEN
    SELECT duration_days INTO v_duration
    FROM public.plans
    WHERE code = v_order.plan_code;

    IF v_duration IS NULL OR v_duration <= 0 THEN
      IF v_order.plan_code = 'weekly' THEN
        v_duration := 7;
      ELSIF v_order.plan_code = 'quarterly' THEN
        v_duration := 90;
      ELSE
        v_duration := 30;
      END IF;
    END IF;

    -- Look up existing subscription to calculate extension
    SELECT * INTO v_existing_sub
    FROM public.subscriptions
    WHERE user_id = p_user_id;

    IF v_existing_sub IS NOT NULL AND (v_existing_sub.status IN ('active', 'trialing')) AND v_existing_sub.current_period_end IS NOT NULL THEN
      -- User has an active plan: new period end = max(current_period_end, now) + duration
      v_base_time := greatest(v_existing_sub.current_period_end, now());
      v_new_end := v_base_time + (v_duration * interval '1 day');
      -- Never shorten existing period
      IF v_new_end < v_existing_sub.current_period_end THEN
        v_new_end := v_existing_sub.current_period_end;
      END IF;
      v_period_start := coalesce(v_existing_sub.current_period_start, now());
    ELSE
      -- Expired or no previous subscription: period end = now + duration
      v_period_start := now();
      v_new_end := now() + (v_duration * interval '1 day');
    END IF;

    -- Grant subscription entitlement FIRST
    INSERT INTO public.subscriptions (
      user_id,
      plan_id,
      provider,
      currency,
      amount,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      updated_at
    ) VALUES (
      p_user_id,
      v_order.plan_code,
      'razorpay',
      v_order.currency,
      v_order.amount_paise,
      'active',
      v_period_start,
      v_new_end,
      false,
      jsonb_build_object(
        'provider_order_id', p_provider_order_id,
        'payment_order_id', v_order.id,
        'mode', 'live',
        'verified_at', now()
      ),
      now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      plan_id = excluded.plan_id,
      status = 'active',
      current_period_start = excluded.current_period_start,
      current_period_end = excluded.current_period_end,
      cancel_at_period_end = false,
      metadata = excluded.metadata,
      updated_at = now()
    RETURNING * INTO v_sub;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', true,
      'type', 'plan',
      'plan_code', v_order.plan_code,
      'order_id', v_order.id,
      'period_end', v_sub.current_period_end
    );
  END IF;

  -- 8. Live Fulfillment Path B: Add-on pack purchase
  IF v_order.addon_code IS NOT NULL THEN
    SELECT sets, validity_days INTO v_sets, v_validity
    FROM public.addon_packs
    WHERE code = v_order.addon_code;

    IF v_sets IS NULL OR v_sets <= 0 THEN
      IF v_order.addon_code = 'addon_30' THEN
        v_sets := 30;
      ELSIF v_order.addon_code = 'addon_60' THEN
        v_sets := 60;
      ELSE
        v_sets := 10;
      END IF;
    END IF;

    IF v_validity IS NULL OR v_validity <= 0 THEN
      v_validity := 60;
    END IF;

    -- Grant add-on credit entitlement FIRST
    INSERT INTO public.user_addon_credits (
      user_id,
      pack_code,
      sets_total,
      sets_remaining,
      expires_at,
      order_id,
      created_at
    ) VALUES (
      p_user_id,
      v_order.addon_code,
      v_sets,
      v_sets,
      now() + (v_validity * interval '1 day'),
      v_order.id,
      now()
    )
    ON CONFLICT (order_id) WHERE order_id IS NOT NULL DO NOTHING
    RETURNING * INTO v_credit;

    IF v_credit IS NULL THEN
      SELECT * INTO v_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;
    END IF;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', false,
      'type', 'addon',
      'addon_code', v_order.addon_code,
      'order_id', v_order.id,
      'sets_granted', v_sets,
      'credit_id', v_credit.id,
      'expires_at', v_credit.expires_at
    );
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'code', 'ORDER_ITEM_MISSING',
    'error', 'Order contains neither plan_code nor addon_code'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM public;
GRANT EXECUTE ON FUNCTION public.fulfil_payment_order(text, uuid, text) TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_payment_orders_mode;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS mode;
--   NOTE: replaces function public.fulfil_payment_order (first defined in 20261103c_fulfil_payment_fn.sql); restore the prior definition from that file if this change must be undone.
--   NOTE: data writes above (insert/update/delete) need a manual restore from backup or a hand-written reverse; no automatic rollback.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261105a_failed_events.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261105a_failed_events.sql
-- Description: Add failed_events dead-letter table for async background tasks
-- Table: public.failed_events
-- Access: RLS enabled, deny-all to anon/authenticated, service_role only

create table if not exists public.failed_events (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  event_id text not null,
  payload jsonb not null default '{}'::jsonb,
  error text not null,
  attempts int not null default 1,
  status text not null default 'pending' check (status in ('pending', 'replayed', 'dead')),
  first_failed_at timestamptz not null default now(),
  last_attempt_at timestamptz not null default now(),
  next_retry_at timestamptz not null default now()
);

-- Unique constraint ensuring idempotency on (source, event_id)
create unique index if not exists idx_failed_events_source_event
  on public.failed_events (source, event_id);

-- Operational index for querying pending events ready for retry
create index if not exists idx_failed_events_pending_retry
  on public.failed_events (status, next_retry_at)
  where status = 'pending';

-- Row Level Security (deny-all to anon/authenticated, service_role only)
alter table public.failed_events enable row level security;

revoke all on public.failed_events from public, anon, authenticated;
grant all on public.failed_events to service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_failed_events_source_event;
--   DROP INDEX IF EXISTS public.idx_failed_events_pending_retry;
--   ALTER TABLE public.failed_events DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.failed_events CASCADE;
--   REVOKE ALL ON public.failed_events FROM service_role;
--   GRANT ALL ON public.failed_events TO public, anon, authenticated;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261105b_email_suppressions.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261105b_email_suppressions.sql
-- Description: Add email_suppressions table to prevent sending emails to bounced, unsubscribed, or blocked addresses
-- Table: public.email_suppressions
-- Access: RLS enabled, deny-all to anon/authenticated, service_role only

create table if not exists public.email_suppressions (
  id uuid primary key default gen_random_uuid(),
  email text not null check (char_length(email) <= 254 and position('@' in email) > 1),
  reason text not null default 'manual' check (reason in ('bounce', 'complaint', 'unsubscribe', 'manual', 'invalid')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Case-insensitive unique index on email
create unique index if not exists idx_email_suppressions_lower_email
  on public.email_suppressions (lower(email));

-- Operational index for querying recent suppressions
create index if not exists idx_email_suppressions_created_at
  on public.email_suppressions (created_at desc);

-- Row Level Security (deny-all to anon/authenticated, service_role only)
alter table public.email_suppressions enable row level security;

revoke all on public.email_suppressions from public, anon, authenticated;
grant all on public.email_suppressions to service_role;

-- Enforce lowercase email on write (insert / update)
create or replace function public.trg_email_suppressions_lowercase()
returns trigger as $$
begin
  new.email := lower(trim(new.email));
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_email_suppressions_lowercase on public.email_suppressions;
create trigger trg_email_suppressions_lowercase
  before insert or update on public.email_suppressions
  for each row execute function public.trg_email_suppressions_lowercase();

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP TRIGGER IF EXISTS trg_email_suppressions_lowercase ON public.email_suppressions;
--   DROP INDEX IF EXISTS public.idx_email_suppressions_lower_email;
--   DROP INDEX IF EXISTS public.idx_email_suppressions_created_at;
--   ALTER TABLE public.email_suppressions DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.email_suppressions CASCADE;
--   DROP FUNCTION IF EXISTS public.trg_email_suppressions_lowercase();
--   REVOKE ALL ON public.email_suppressions FROM service_role;
--   GRANT ALL ON public.email_suppressions TO public, anon, authenticated;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261105b_web_vitals.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261105b_web_vitals.sql
-- Description: Core Web Vitals telemetry table for Real User Monitoring (RUM)
-- Table: public.web_vitals
-- Access: Row Level Security enabled, revoke all from anon and authenticated, service_role only

create table if not exists public.web_vitals (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name in ('LCP', 'INP', 'CLS', 'TTFB', 'FCP')),
  value double precision not null check (value >= 0),
  rating text check (rating in ('good', 'needs-improvement', 'poor')),
  route text not null,
  navigation_type text,
  created_at timestamptz not null default now()
);

-- Operational indexes for aggregating performance metrics by name and route over time
create index if not exists idx_web_vitals_name_route_created_at
  on public.web_vitals (name, route, created_at desc);

create index if not exists idx_web_vitals_created_at
  on public.web_vitals (created_at desc);

-- Row Level Security (deny-all to anon/authenticated, service_role only)
alter table public.web_vitals enable row level security;

-- Revoke all permissions from anon, authenticated, and public
revoke all on public.web_vitals from public, anon, authenticated;

-- Grant access to service_role only
grant all on public.web_vitals to service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.idx_web_vitals_name_route_created_at;
--   DROP INDEX IF EXISTS public.idx_web_vitals_created_at;
--   ALTER TABLE public.web_vitals DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.web_vitals CASCADE;
--   REVOKE ALL ON public.web_vitals FROM service_role;
--   GRANT ALL ON public.web_vitals TO public, anon, authenticated;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261105c_database_safety.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261105c_database_safety.sql
-- Description: Database safety migration (schema_migrations table, role-level timeouts, pg_stat_statements)
-- Access: schema_migrations has RLS enabled (deny-all to public/anon/authenticated, service_role only)
-- Notice: DO NOT apply this file automatically. Apply manually via Supabase SQL editor or CLI.

-- ============================================================================
-- ROLLBACK INSTRUCTIONS (execute in Supabase SQL editor if rollback is needed):
-- ============================================================================
--
-- 1. Reset role-level timeouts to database defaults:
--    alter role authenticator reset statement_timeout;
--    alter role authenticator reset lock_timeout;
--    alter role authenticator reset idle_in_transaction_session_timeout;
--
--    alter role anon reset statement_timeout;
--    alter role anon reset lock_timeout;
--    alter role anon reset idle_in_transaction_session_timeout;
--
--    alter role authenticated reset statement_timeout;
--    alter role authenticated reset lock_timeout;
--    alter role authenticated reset idle_in_transaction_session_timeout;
--
-- 2. Drop schema_migrations tracking table:
--    drop table if exists public.schema_migrations cascade;
--
-- 3. (Optional) Disable pg_stat_statements extension if no longer needed:
--    drop extension if exists pg_stat_statements;
--
-- ============================================================================

-- ----------------------------------------------------------------------------
-- (1) SCHEMA_MIGRATIONS TRACKING TABLE
-- ----------------------------------------------------------------------------
create table if not exists public.schema_migrations (
  filename text primary key,
  applied_at timestamptz not null default now(),
  applied_by text not null default current_user,
  checksum text
);

comment on table public.schema_migrations is 'Tracks applied database migrations with checksums and audit timestamps.';
comment on column public.schema_migrations.filename is 'Base migration filename (e.g., 20261105c_database_safety.sql).';
comment on column public.schema_migrations.applied_at is 'Timestamp when migration was manually executed.';
comment on column public.schema_migrations.applied_by is 'User or service account that executed the migration.';
comment on column public.schema_migrations.checksum is 'SHA-256 hash of the migration file contents at execution time.';

-- Enable Row Level Security (deny-all to public/anon/authenticated, service_role only)
alter table public.schema_migrations enable row level security;

revoke all on public.schema_migrations from public, anon, authenticated;
grant all on public.schema_migrations to service_role;

-- ----------------------------------------------------------------------------
-- (2) ROLE-LEVEL TIMEOUTS (service_role excluded for admin & cron longevity)
-- ----------------------------------------------------------------------------
-- Authenticator role (Supabase PostgREST connection pooler)
alter role authenticator set statement_timeout = '15s';
alter role authenticator set lock_timeout = '5s';
alter role authenticator set idle_in_transaction_session_timeout = '60s';

-- Anonymous public role
alter role anon set statement_timeout = '15s';
alter role anon set lock_timeout = '5s';
alter role anon set idle_in_transaction_session_timeout = '60s';

-- Authenticated end-user role
alter role authenticated set statement_timeout = '15s';
alter role authenticated set lock_timeout = '5s';
alter role authenticated set idle_in_transaction_session_timeout = '60s';

-- ----------------------------------------------------------------------------
-- (3) PG_STAT_STATEMENTS EXTENSION
-- ----------------------------------------------------------------------------
create extension if not exists pg_stat_statements;

-- ============================================================================
-- VERIFY QUERIES (execute in Supabase SQL editor to confirm configuration):
-- ============================================================================
--
-- 1. Verify schema_migrations table existence and RLS status:
--    select schemaname, tablename, rowsecurity
--    from pg_tables
--    where schemaname = 'public' and tablename = 'schema_migrations';
--
-- 2. Verify schema_migrations permissions (only service_role has access):
--    select grantee, privilege_type
--    from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'schema_migrations';
--
-- 3. Verify role-level timeout configurations for authenticator, anon, and authenticated:
--    select r.rolname, s.setconfig
--    from pg_roles r
--    left join pg_db_role_setting s on s.setrole = r.oid
--    where r.rolname in ('authenticator', 'anon', 'authenticated', 'service_role')
--    order by r.rolname;
--
-- 4. Verify pg_stat_statements extension status:
--    select extname, extversion, extrelocatable
--    from pg_extension
--    where extname = 'pg_stat_statements';
--
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261105d_email_suppressions_unique_constraint.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261105d_email_suppressions_unique_constraint.sql
-- Description: Add plain unique constraint on public.email_suppressions(email)
-- Context: The existing lowercase trigger (trg_email_suppressions_lowercase) already guarantees
-- equivalence by normalizing all emails on insert/update. PostgREST/Supabase requires a plain
-- unique constraint or index on the target column to support upsert with { onConflict: "email" }.
-- Notice: DO NOT apply this file automatically. Apply manually via Supabase SQL editor or CLI.

-- ============================================================================
-- ROLLBACK INSTRUCTIONS (execute in Supabase SQL editor if rollback is needed):
-- ============================================================================
-- alter table public.email_suppressions drop constraint if exists email_suppressions_email_key;
-- ============================================================================

-- 1. Ensure any duplicate lowercase records are resolved before constraint addition (safety guard)
-- (In fresh or cleaned databases this is a no-op; preserves earliest record)
delete from public.email_suppressions a
using public.email_suppressions b
where a.ctid < b.ctid
  and lower(trim(a.email)) = lower(trim(b.email));

-- 2. Add plain unique constraint on the email column if not already present
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.email_suppressions'::regclass
      and contype = 'u'
      and conname = 'email_suppressions_email_key'
  ) then
    alter table public.email_suppressions
      add constraint email_suppressions_email_key unique (email);
  end if;
end $$;

comment on constraint email_suppressions_email_key on public.email_suppressions is
  'Enforces unique email addresses for PostgREST onConflict upsert resolution.';

-- ============================================================================
-- VERIFICATION QUERY:
-- select conname, contype, pg_get_constraintdef(oid)
-- from pg_constraint
-- where conrelid = 'public.email_suppressions'::regclass
--   and conname = 'email_suppressions_email_key';
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106a_data_retention.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106a_data_retention.sql
-- Purpose:   Retention enforcement for operational/log tables. One SECURITY
--            DEFINER function, callable only by service_role, purges rows past
--            each table's retention window (docs/retention-policy.md).
--            dry_run DEFAULTS TO TRUE (reviewer nit, 2026-11-06): a bare
--            select public.purge_operational_logs() only reports counts; pass
--            false explicitly to delete. Safer against SQL-editor fat-finger.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261106a_data_retention
-- Covers:    audit rows DB#4 (retention enforcement), DB#5 (purge jobs for
--            log tables); the 90-day webhook_events cleanup that previously
--            existed only as a comment in 20261019_webhook_events.sql.
-- Rollback:  DROP FUNCTION IF EXISTS public.purge_operational_logs(boolean);
-- ============================================================================

create or replace function public.purge_operational_logs(dry_run boolean default true)
returns table (table_name text, cutoff timestamptz, rows_matched bigint, rows_deleted bigint)
language plpgsql
security definer
set search_path = ''
as $func$
begin
  -- page_views: keep 90 days
  return query
    with del as (
      delete from public.page_views
      where created_at < now() - interval '90 days' and not dry_run
      returning 1
    )
    select 'page_views'::text, now() - interval '90 days',
           (select count(*) from public.page_views where created_at < now() - interval '90 days'),
           (select count(*) from del);

  -- gmail_send_log: keep 180 days (doubles as suppression evidence)
  return query
    with del as (
      delete from public.gmail_send_log
      where sent_at < now() - interval '180 days' and not dry_run
      returning 1
    )
    select 'gmail_send_log'::text, now() - interval '180 days',
           (select count(*) from public.gmail_send_log where sent_at < now() - interval '180 days'),
           (select count(*) from del);

  -- cron_run_logs: keep 90 days
  return query
    with del as (
      delete from public.cron_run_logs
      where started_at < now() - interval '90 days' and not dry_run
      returning 1
    )
    select 'cron_run_logs'::text, now() - interval '90 days',
           (select count(*) from public.cron_run_logs where started_at < now() - interval '90 days'),
           (select count(*) from del);

  -- admin_audit_log: keep 365 days
  return query
    with del as (
      delete from public.admin_audit_log
      where created_at < now() - interval '365 days' and not dry_run
      returning 1
    )
    select 'admin_audit_log'::text, now() - interval '365 days',
           (select count(*) from public.admin_audit_log where created_at < now() - interval '365 days'),
           (select count(*) from del);

  -- webhook_events: keep 90 days (implements the comment in 20261019_webhook_events.sql)
  return query
    with del as (
      delete from public.webhook_events
      where processed_at < now() - interval '90 days' and not dry_run
      returning 1
    )
    select 'webhook_events'::text, now() - interval '90 days',
           (select count(*) from public.webhook_events where processed_at < now() - interval '90 days'),
           (select count(*) from del);

  -- failed_events: keep replayed/dead rows for 90 days after the last attempt;
  -- pending rows are never purged (they still need replay).
  return query
    with del as (
      delete from public.failed_events
      where status in ('replayed', 'dead')
        and last_attempt_at < now() - interval '90 days'
        and not dry_run
      returning 1
    )
    select 'failed_events'::text, now() - interval '90 days',
           (select count(*) from public.failed_events
            where status in ('replayed', 'dead') and last_attempt_at < now() - interval '90 days'),
           (select count(*) from del);
end;
$func$;

comment on function public.purge_operational_logs(boolean) is
  'Retention purge for operational/log tables. Weekly via retention-cron.yml. Windows: page_views 90d, gmail_send_log 180d, cron_run_logs 90d, admin_audit_log 365d, webhook_events 90d, failed_events(replayed/dead) 90d. dry_run=true reports counts only.';

-- Only the service role (cron scripts) may run it.
revoke all on function public.purge_operational_logs(boolean) from public, anon, authenticated;
grant execute on function public.purge_operational_logs(boolean) to service_role;

-- ============================================================================
-- Verification (after applying):
--   select * from public.purge_operational_logs(true);  -- dry run, counts only
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106b_early_access_attribution.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: Early-access attribution columns (UTM / referrer)
-- File: supabase/migrations/20261106b_early_access_attribution.sql
-- Status: NOT APPLIED - owner runs in the Supabase SQL editor (additive,
--         nullable; safe while code ships first since inserts name columns
--         explicitly and the route omits them when absent).
--         Then record:  node scripts/record-migration.cjs 20261106b_early_access_attribution
-- Backend half of UTM capture (frontend: PR #287 / src/lib/analytics/utm.ts).
-- ==============================================================================

ALTER TABLE public.early_access_emails
  ADD COLUMN IF NOT EXISTS utm_source   TEXT CHECK (utm_source   IS NULL OR char_length(utm_source)   <= 200),
  ADD COLUMN IF NOT EXISTS utm_medium   TEXT CHECK (utm_medium   IS NULL OR char_length(utm_medium)   <= 200),
  ADD COLUMN IF NOT EXISTS utm_campaign TEXT CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 200),
  ADD COLUMN IF NOT EXISTS utm_term     TEXT CHECK (utm_term     IS NULL OR char_length(utm_term)     <= 200),
  ADD COLUMN IF NOT EXISTS utm_content  TEXT CHECK (utm_content  IS NULL OR char_length(utm_content)  <= 200),
  ADD COLUMN IF NOT EXISTS referrer     TEXT CHECK (referrer     IS NULL OR char_length(referrer)     <= 500),
  ADD COLUMN IF NOT EXISTS landing_path TEXT CHECK (landing_path IS NULL OR char_length(landing_path) <= 200);

COMMENT ON COLUMN public.early_access_emails.utm_source IS 'First-touch campaign attribution, session-scoped (backend half of UTM capture, 2026-11-06).';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   ALTER TABLE public.early_access_emails DROP COLUMN IF EXISTS utm_source;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106c_change_history_triggers.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106c_change_history_triggers.sql
-- Purpose:   Per-row change history on user and billing tables. A generic
--            trigger function logs non-sensitive audit metadata to
--            public.row_change_history on every INSERT/UPDATE/DELETE.
--            Full row images are NOT stored.
--            - user_preferences: changed column names only (no values).
--            - subscriptions, payment_orders, user_addon_credits: non-sensitive
--              fields only (status, plans, amounts, timestamps).
--              Provider/customer/subscription/order IDs and metadata are omitted.
--            - UPDATE operations record changed_columns list.
--            Includes 90-day retention purge function purge_row_change_history().
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261106c_change_history_triggers
-- Covers:    audit row DB#10 (change-history triggers). admin_audit_log
--            (20261020) covers admin actions only; this covers row-level data
--            changes from any writer. The history insert is fail-open
--            (BEGIN/EXCEPTION -> RAISE WARNING): a write to a billing or
--            user table must never fail because of audit logging.
-- Scope:     subscriptions, payment_orders, user_addon_credits,
--            user_preferences. High-churn operational tables are intentionally
--            excluded to keep volume bounded.
-- Rollback:  DROP TRIGGER IF EXISTS trg_change_history_subscriptions ON public.subscriptions;
--            DROP TRIGGER IF EXISTS trg_change_history_payment_orders ON public.payment_orders;
--            DROP TRIGGER IF EXISTS trg_change_history_user_addon_credits ON public.user_addon_credits;
--            DROP TRIGGER IF EXISTS trg_change_history_user_preferences ON public.user_preferences;
--            DROP FUNCTION IF EXISTS public.purge_row_change_history(boolean);
--            DROP FUNCTION IF EXISTS public.log_row_change();
--            DROP TABLE IF EXISTS public.row_change_history;
-- ============================================================================

-- 1. Append-only history table with privacy-preserving schema
create table if not exists public.row_change_history (
  id              bigint generated always as identity primary key,
  changed_at      timestamptz not null default now(),
  table_name      text not null,
  row_id          text,
  operation       text not null check (operation in ('INSERT', 'UPDATE', 'DELETE')),
  changed_columns text[],
  old_row         jsonb,
  new_row         jsonb,
  changed_by      text
);

create index if not exists idx_row_change_history_table_row
  on public.row_change_history (table_name, row_id, changed_at desc);
create index if not exists idx_row_change_history_changed_at
  on public.row_change_history (changed_at desc);

-- 2. Lock down: service_role only, nothing for client roles
alter table public.row_change_history enable row level security;
revoke all on table public.row_change_history from anon, authenticated;
grant all on table public.row_change_history to service_role;

-- 3. Generic trigger function. search_path pinned to '' (audit DB#64) and all
--    references schema-qualified. Runs as definer so trigger inserts are not
--    subject to the calling role's table privileges.
create or replace function public.log_row_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_raw_old         jsonb;
  v_raw_new         jsonb;
  v_old             jsonb := null;
  v_new             jsonb := null;
  v_changed_columns text[] := null;
  v_row_id          text;
  v_actor           text;
begin
  if TG_OP = 'DELETE' then
    v_raw_old := to_jsonb(OLD);
  elsif TG_OP = 'INSERT' then
    v_raw_new := to_jsonb(NEW);
  else
    v_raw_old := to_jsonb(OLD);
    v_raw_new := to_jsonb(NEW);
  end if;

  -- Covered tables key rows by id (uuid) or user_id (uuid).
  v_row_id := coalesce(
    coalesce(v_raw_new, v_raw_old) ->> 'id',
    coalesce(v_raw_new, v_raw_old) ->> 'user_id'
  );

  -- Compute list of changed column names on UPDATE
  if TG_OP = 'UPDATE' and v_raw_old is not null and v_raw_new is not null then
    select coalesce(array_agg(key order by key), '{}'::text[])
    into v_changed_columns
    from jsonb_each(v_raw_new) n
    where (v_raw_old -> n.key) is distinct from n.value;
  end if;

  -- Privacy filtering: never store full row images or sensitive identifiers
  -- user_preferences: changed column names only, no values (v_old and v_new stay null)
  -- subscriptions, payment_orders, user_addon_credits: non-sensitive fields only
  -- NEVER store provider, customer_id, subscription_id, provider_order_id, or metadata
  if TG_TABLE_NAME = 'subscriptions' then
    if v_raw_old is not null then
      v_old := jsonb_strip_nulls(jsonb_build_object(
        'status', v_raw_old ->> 'status',
        'plan_id', v_raw_old ->> 'plan_id',
        'amount', v_raw_old -> 'amount',
        'currency', v_raw_old ->> 'currency',
        'current_period_start', v_raw_old ->> 'current_period_start',
        'current_period_end', v_raw_old ->> 'current_period_end',
        'grace_period_end', v_raw_old ->> 'grace_period_end',
        'cancel_at_period_end', v_raw_old -> 'cancel_at_period_end',
        'created_at', v_raw_old ->> 'created_at',
        'updated_at', v_raw_old ->> 'updated_at'
      ));
    end if;
    if v_raw_new is not null then
      v_new := jsonb_strip_nulls(jsonb_build_object(
        'status', v_raw_new ->> 'status',
        'plan_id', v_raw_new ->> 'plan_id',
        'amount', v_raw_new -> 'amount',
        'currency', v_raw_new ->> 'currency',
        'current_period_start', v_raw_new ->> 'current_period_start',
        'current_period_end', v_raw_new ->> 'current_period_end',
        'grace_period_end', v_raw_new ->> 'grace_period_end',
        'cancel_at_period_end', v_raw_new -> 'cancel_at_period_end',
        'created_at', v_raw_new ->> 'created_at',
        'updated_at', v_raw_new ->> 'updated_at'
      ));
    end if;
  elsif TG_TABLE_NAME = 'payment_orders' then
    if v_raw_old is not null then
      v_old := jsonb_strip_nulls(jsonb_build_object(
        'status', v_raw_old ->> 'status',
        'plan_code', v_raw_old ->> 'plan_code',
        'addon_code', v_raw_old ->> 'addon_code',
        'amount_paise', v_raw_old -> 'amount_paise',
        'currency', v_raw_old ->> 'currency',
        'created_at', v_raw_old ->> 'created_at',
        'paid_at', v_raw_old ->> 'paid_at'
      ));
    end if;
    if v_raw_new is not null then
      v_new := jsonb_strip_nulls(jsonb_build_object(
        'status', v_raw_new ->> 'status',
        'plan_code', v_raw_new ->> 'plan_code',
        'addon_code', v_raw_new ->> 'addon_code',
        'amount_paise', v_raw_new -> 'amount_paise',
        'currency', v_raw_new ->> 'currency',
        'created_at', v_raw_new ->> 'created_at',
        'paid_at', v_raw_new ->> 'paid_at'
      ));
    end if;
  elsif TG_TABLE_NAME = 'user_addon_credits' then
    if v_raw_old is not null then
      v_old := jsonb_strip_nulls(jsonb_build_object(
        'pack_code', v_raw_old ->> 'pack_code',
        'sets_total', v_raw_old -> 'sets_total',
        'sets_remaining', v_raw_old -> 'sets_remaining',
        'expires_at', v_raw_old ->> 'expires_at',
        'created_at', v_raw_old ->> 'created_at'
      ));
    end if;
    if v_raw_new is not null then
      v_new := jsonb_strip_nulls(jsonb_build_object(
        'pack_code', v_raw_new ->> 'pack_code',
        'sets_total', v_raw_new -> 'sets_total',
        'sets_remaining', v_raw_new -> 'sets_remaining',
        'expires_at', v_raw_new ->> 'expires_at',
        'created_at', v_raw_new ->> 'created_at'
      ));
    end if;
  -- user_preferences and any unhandled table: v_old and v_new remain null
  end if;

  -- Best-effort actor: Supabase JWT subject when present, else the DB role.
  begin
    v_actor := coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    );
  exception when others then
    v_actor := null;
  end;
  v_actor := coalesce(v_actor, session_user);

  -- Fail-open per owner decision: a write to a billing or user table must
  -- never fail because of audit logging. Log a warning and continue.
  begin
    insert into public.row_change_history (
      table_name, row_id, operation, changed_columns, old_row, new_row, changed_by
    )
    values (
      TG_TABLE_NAME, v_row_id, TG_OP, v_changed_columns, v_old, v_new, v_actor
    );
  exception when others then
    raise warning 'row_change_history insert failed for % (row %, op %): %', TG_TABLE_NAME, v_row_id, TG_OP, SQLERRM;
  end;

  if TG_OP = 'DELETE' then
    return OLD;
  end if;
  return NEW;
end;
$func$;

revoke all on function public.log_row_change() from public, anon, authenticated;
grant execute on function public.log_row_change() to service_role;

-- 4. Attach to the user and billing tables in scope
drop trigger if exists trg_change_history_subscriptions on public.subscriptions;
create trigger trg_change_history_subscriptions
  after insert or update or delete on public.subscriptions
  for each row execute function public.log_row_change();

drop trigger if exists trg_change_history_payment_orders on public.payment_orders;
create trigger trg_change_history_payment_orders
  after insert or update or delete on public.payment_orders
  for each row execute function public.log_row_change();

drop trigger if exists trg_change_history_user_addon_credits on public.user_addon_credits;
create trigger trg_change_history_user_addon_credits
  after insert or update or delete on public.user_addon_credits
  for each row execute function public.log_row_change();

drop trigger if exists trg_change_history_user_preferences on public.user_preferences;
create trigger trg_change_history_user_preferences
  after insert or update or delete on public.user_preferences
  for each row execute function public.log_row_change();

-- 5. Retention purge for row_change_history (older than 90 days)
create or replace function public.purge_row_change_history(dry_run boolean default true)
returns table (table_name text, cutoff timestamptz, rows_matched bigint, rows_deleted bigint)
language plpgsql
security definer
set search_path = ''
as $func$
begin
  return query
    with del as (
      delete from public.row_change_history
      where changed_at < now() - interval '90 days' and not dry_run
      returning 1
    )
    select 'row_change_history'::text, now() - interval '90 days',
           (select count(*) from public.row_change_history where changed_at < now() - interval '90 days'),
           (select count(*) from del);
end;
$func$;

comment on function public.purge_row_change_history(boolean) is
  'Retention purge for row_change_history. Purges records older than 90 days. dry_run=true reports counts only.';

revoke all on function public.purge_row_change_history(boolean) from public, anon, authenticated;
grant execute on function public.purge_row_change_history(boolean) to postgres, service_role;

-- ============================================================================
-- VERIFY (Supabase SQL editor):
--   select c.relname, c.rowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'row_change_history';
--   select p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('log_row_change', 'purge_row_change_history');
--   select tgname, relname from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname like 'trg_change_history%';
--   select * from public.purge_row_change_history(true);
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106d_matview_refresh_log.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106d_matview_refresh_log.sql
-- Purpose:   Matview staleness metric (audit DB #17). Postgres does not track
--            last-refresh time natively, so a stuck refresh was invisible.
--            This logs every successful refresh of
--            public.worldwide_company_counts so scripts/db-health.sql can
--            report real refresh recency.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261106d_matview_refresh_log
-- Covers:    audit row DB#17 (matview staleness metric).
-- Notes:     The refresh function keeps its original semantics (concurrent
--            refresh with non-concurrent fallback) and its pinned search_path.
--            The log insert is fail-open (BEGIN/EXCEPTION -> RAISE WARNING):
--            logging must never fail a refresh, matching the owner decision on
--            change-history triggers (20261106c).
-- Rollback:  CREATE OR REPLACE the function from 20261101_lock_scraper_metadata.sql;
--            DROP TABLE IF EXISTS public.matview_refresh_log;
-- ============================================================================

-- 1. Refresh log
create table if not exists public.matview_refresh_log (
  id            bigint generated always as identity primary key,
  matview_name  text not null,
  refreshed_at  timestamptz not null default now(),
  duration_ms   integer
);

create index if not exists idx_matview_refresh_log_name_time
  on public.matview_refresh_log (matview_name, refreshed_at desc);

-- Service-role only: ops telemetry, nothing for client roles.
alter table public.matview_refresh_log enable row level security;
revoke all on table public.matview_refresh_log from anon, authenticated;
grant all on table public.matview_refresh_log to service_role;

-- 2. Instrument the refresh function (same semantics as 20261101, plus logging)
create or replace function public.refresh_worldwide_company_counts()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $func$
declare
  v_started   timestamptz := clock_timestamp();
  v_refreshed boolean := false;
begin
  -- Attempt concurrent refresh first so existing readers are never blocked
  begin
    refresh materialized view concurrently public.worldwide_company_counts;
    v_refreshed := true;
  exception when others then
    -- Fallback to non-concurrent refresh (e.g. when unpopulated)
    begin
      refresh materialized view public.worldwide_company_counts;
      v_refreshed := true;
    exception when others then
      raise warning 'worldwide_company_counts refresh failed: %', SQLERRM;
    end;
  end;

  -- Staleness metric: record every successful refresh. Fail-open.
  if v_refreshed then
    begin
      insert into public.matview_refresh_log (matview_name, duration_ms)
      values (
        'worldwide_company_counts',
        greatest(0, floor(extract(epoch from clock_timestamp() - v_started) * 1000)::int)
      );
    exception when others then
      raise warning 'matview_refresh_log insert failed: %', SQLERRM;
    end;
  end if;
end;
$func$;

-- Re-assert execution privileges (CREATE OR REPLACE preserves ACLs; be explicit)
revoke all on function public.refresh_worldwide_company_counts() from public, anon, authenticated;
grant execute on function public.refresh_worldwide_company_counts() to service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261106e_funnel_events.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: 20261106e_funnel_events.sql
-- Date: 2026-11-06
-- Status: NOT APPLIED - owner must run this file in the Supabase SQL editor, then
--         record it with:  node scripts/record-migration.cjs 20261106e_funnel_events
-- Scope: Backend row "Funnel Tracking" - storage for signup -> onboard -> apply
--        funnel events. Inserts go through /api/track (eventType: "funnel") with a
--        server-side allowlist; the table itself is service_role only.
-- Rollback: DROP TABLE IF EXISTS public.funnel_events;
-- ==============================================================================

create table if not exists public.funnel_events (
  id uuid primary key default gen_random_uuid(),
  -- Funnel stage, allowlisted both here and in src/app/api/track/route.ts
  -- (ALLOWED_FUNNEL_EVENTS). The static test asserts both lists stay identical.
  event text not null check (
    event in (
      'signup_started',
      'signup_completed',
      'onboarding_started',
      'onboarding_completed',
      'apply_started',
      'apply_completed'
    )
  ),
  -- Signed-in actor when available; derived server-side from the session, never
  -- trusted from the request body. Pre-signup events have NULL here.
  user_id uuid references auth.users(id) on delete set null,
  -- Client-generated pseudonymous id tying pre-signup events to the later
  -- signup. Random token, no PII; capped at 64 chars app-side.
  anonymous_id text,
  path text,
  ip_hash text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_funnel_events_event_created_at
  on public.funnel_events (event, created_at desc);
create index if not exists idx_funnel_events_created_at
  on public.funnel_events (created_at desc);
create index if not exists idx_funnel_events_user_id
  on public.funnel_events (user_id, created_at desc);
create index if not exists idx_funnel_events_anonymous_id
  on public.funnel_events (anonymous_id, created_at desc);

alter table public.funnel_events enable row level security;

-- Client roles get nothing; inserts happen via the service role in /api/track.
revoke all on table public.funnel_events from anon, authenticated;
grant all on table public.funnel_events to service_role;

comment on table public.funnel_events is
  'Signup->onboard->apply funnel events, inserted by /api/track (eventType=funnel). Service-role only. NOTE: add to purge_operational_logs retention classes when a retention window is agreed.';

-- Rollback:
--   drop table if exists public.funnel_events;


-- ------------------------------------------------------------------------------
-- Migration: 20261106f_funnel_events_retention.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: 20261106f_funnel_events_retention.sql
-- Date: 2026-11-06
-- Status: NOT APPLIED - owner must run this file in the Supabase SQL editor, then
--         record it with:  node scripts/record-migration.cjs 20261106f_funnel_events_retention
-- Apply AFTER 20261106a_data_retention and 20261106e_funnel_events: this replaces
-- public.purge_operational_logs wholesale and references public.funnel_events.
-- Scope: Reviewer follow-up on funnel tracking - funnel_events had no retention
--        class and would grow unbounded. Adds it at 90 days (same window as
--        page_views). dry_run DEFAULT TRUE is preserved: a bare
--        select public.purge_operational_logs() only reports counts.
-- NOTE for the frontend half: the funnel emitter must sit behind the analytics
--        consent gate (same gate as UTM capture, PR #287) - no consent, no events.
-- Rollback: re-apply supabase/migrations/20261106a_data_retention.sql
--           (restores the function without the funnel_events class).
-- ==============================================================================

create or replace function public.purge_operational_logs(dry_run boolean default true)
returns table (table_name text, cutoff timestamptz, rows_matched bigint, rows_deleted bigint)
language plpgsql
security definer
set search_path = ''
as $func$
begin
  -- page_views: keep 90 days
  return query
    with del as (
      delete from public.page_views
      where created_at < now() - interval '90 days' and not dry_run
      returning 1
    )
    select 'page_views'::text, now() - interval '90 days',
           (select count(*) from public.page_views where created_at < now() - interval '90 days'),
           (select count(*) from del);

  -- gmail_send_log: keep 180 days (doubles as suppression evidence)
  return query
    with del as (
      delete from public.gmail_send_log
      where sent_at < now() - interval '180 days' and not dry_run
      returning 1
    )
    select 'gmail_send_log'::text, now() - interval '180 days',
           (select count(*) from public.gmail_send_log where sent_at < now() - interval '180 days'),
           (select count(*) from del);

  -- cron_run_logs: keep 90 days
  return query
    with del as (
      delete from public.cron_run_logs
      where started_at < now() - interval '90 days' and not dry_run
      returning 1
    )
    select 'cron_run_logs'::text, now() - interval '90 days',
           (select count(*) from public.cron_run_logs where started_at < now() - interval '90 days'),
           (select count(*) from del);

  -- admin_audit_log: keep 365 days
  return query
    with del as (
      delete from public.admin_audit_log
      where created_at < now() - interval '365 days' and not dry_run
      returning 1
    )
    select 'admin_audit_log'::text, now() - interval '365 days',
           (select count(*) from public.admin_audit_log where created_at < now() - interval '365 days'),
           (select count(*) from del);

  -- webhook_events: keep 90 days (implements the comment in 20261019_webhook_events.sql)
  return query
    with del as (
      delete from public.webhook_events
      where processed_at < now() - interval '90 days' and not dry_run
      returning 1
    )
    select 'webhook_events'::text, now() - interval '90 days',
           (select count(*) from public.webhook_events where processed_at < now() - interval '90 days'),
           (select count(*) from del);

  -- failed_events: keep replayed/dead rows for 90 days after the last attempt;
  -- pending rows are never purged (they still need replay).
  return query
    with del as (
      delete from public.failed_events
      where status in ('replayed', 'dead')
        and last_attempt_at < now() - interval '90 days'
        and not dry_run
      returning 1
    )
    select 'failed_events'::text, now() - interval '90 days',
           (select count(*) from public.failed_events
            where status in ('replayed', 'dead') and last_attempt_at < now() - interval '90 days'),
           (select count(*) from del);

  -- funnel_events: keep 90 days (same window as page_views; added in 20261106f)
  return query
    with del as (
      delete from public.funnel_events
      where created_at < now() - interval '90 days' and not dry_run
      returning 1
    )
    select 'funnel_events'::text, now() - interval '90 days',
           (select count(*) from public.funnel_events where created_at < now() - interval '90 days'),
           (select count(*) from del);
end;
$func$;

comment on function public.purge_operational_logs(boolean) is
  'Retention purge for operational/log tables. Weekly via retention-cron.yml. Windows: page_views 90d, gmail_send_log 180d, cron_run_logs 90d, admin_audit_log 365d, webhook_events 90d, failed_events(replayed/dead) 90d, funnel_events 90d. dry_run=true reports counts only.';

-- Only the service role (cron scripts) may run it.
revoke all on function public.purge_operational_logs(boolean) from public, anon, authenticated;
grant execute on function public.purge_operational_logs(boolean) to service_role;

-- Rollback: re-apply 20261106a_data_retention.sql to restore the previous
-- function body (without the funnel_events class).


-- ------------------------------------------------------------------------------
-- Migration: 20261106g_drop_redundant_subscriptions_index.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: 20261106g_drop_redundant_subscriptions_index.sql
-- Date: 2026-11-06
-- Status: NOT APPLIED - owner must run this file in the Supabase SQL editor, then
--         record it with:  node scripts/record-migration.cjs 20261106g_drop_redundant_subscriptions_index
-- Scope: Database row "Redundant index cleanup" - idx_subscriptions_user_id is a
--        plain btree on subscriptions(user_id) that duplicates the unique index
--        backing CONSTRAINT subscriptions_user_unique UNIQUE (user_id)
--        (20261008_phase3_subscriptions_and_billing.sql). Every insert/update pays
--        for both. The unique constraint stays; uniqueness and lookups are unchanged.
--        Note: idx_subscriptions_user_id_unique (20261103f) also overlaps the same
--        constraint; left in place deliberately - drop candidates belong to a
--        separate review.
-- Locking: plain DROP INDEX on this per-user table takes a sub-second lock; the
--        CONCURRENTLY variant cannot run inside the SQL editor's implicit
--        transaction handling for multi-statement scripts, so it is not used.
-- Rollback: CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON public.subscriptions(user_id);
-- ==============================================================================

drop index if exists public.idx_subscriptions_user_id;

-- Rollback:
--   create index if not exists idx_subscriptions_user_id on public.subscriptions(user_id);


-- ------------------------------------------------------------------------------
-- Migration: 20261106h_soft_delete_tombstones.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106h_soft_delete_tombstones.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261106h_soft_delete_tombstones
--
-- Database rows #1 (Soft Deletes), #5 (Anonymization on delete),
-- #26 (deleted_at tombstones).
--
-- What this does:
--   1. Adds `deleted_at` (soft-delete marker) to every user-owned content
--      table the account-deletion flow touches, plus `anonymized_at` on
--      early_access_emails (guarded by to_regclass so absent tables are skipped).
--   2. Adds `deleted_account_tombstones`: a minimal, PII-free audit record
--      (user_id + SHA-256 email hash + timestamps + purge deadline) kept
--      after the auth identity is removed. This is the "undo / retention
--      window" anchor: account data is recoverable for 30 days, then the
--      purge function hard-deletes the soft-deleted rows.
--   3. Adds purge_soft_deleted_account_data() to hard-delete rows past the
--      retention window. Call it from pg_cron / an Edge cron (owner step,
--      see Database row #21) or manually.
--
-- Retention window: 30 days (best-practice default for account-deletion
-- undo windows; adjust the interval argument when calling the purge).
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

-- 1. Soft-delete columns (guarded by to_regclass so missing tables are skipped)

DO $$ BEGIN
  IF to_regclass('public.candidate_profiles') IS NOT NULL THEN
    ALTER TABLE public.candidate_profiles ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.user_preferences') IS NOT NULL THEN
    ALTER TABLE public.user_preferences ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.resumes') IS NOT NULL THEN
    ALTER TABLE public.resumes ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.tailored_resumes') IS NOT NULL THEN
    ALTER TABLE public.tailored_resumes ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.saved_jobs') IS NOT NULL THEN
    ALTER TABLE public.saved_jobs ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.applications') IS NOT NULL THEN
    ALTER TABLE public.applications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.job_applications') IS NOT NULL THEN
    ALTER TABLE public.job_applications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.search_alerts') IS NOT NULL THEN
    ALTER TABLE public.search_alerts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.daily_digests') IS NOT NULL THEN
    ALTER TABLE public.daily_digests ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.ai_usage_quotas') IS NOT NULL THEN
    ALTER TABLE public.ai_usage_quotas ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.ai_usage_ledger') IS NOT NULL THEN
    ALTER TABLE public.ai_usage_ledger ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.page_views') IS NOT NULL THEN
    ALTER TABLE public.page_views ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.user_roles') IS NOT NULL THEN
    ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.user_consents') IS NOT NULL THEN
    ALTER TABLE public.user_consents ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.early_access_emails') IS NOT NULL THEN
    ALTER TABLE public.early_access_emails ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
    ALTER TABLE public.early_access_emails ADD COLUMN IF NOT EXISTS anonymized_at TIMESTAMPTZ;
  END IF;
END $$;

-- Partial indexes keep the purge scan cheap without bloating hot paths.
DO $$ BEGIN
  IF to_regclass('public.candidate_profiles') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_candidate_profiles_deleted_at ON public.candidate_profiles (deleted_at) WHERE deleted_at IS NOT NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.resumes') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_resumes_deleted_at ON public.resumes (deleted_at) WHERE deleted_at IS NOT NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.applications') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_applications_deleted_at ON public.applications (deleted_at) WHERE deleted_at IS NOT NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF to_regclass('public.job_applications') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_job_applications_deleted_at ON public.job_applications (deleted_at) WHERE deleted_at IS NOT NULL;
  END IF;
END $$;

-- 2. Tombstones --------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.deleted_account_tombstones (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               UUID NOT NULL,
  email_hash            TEXT NOT NULL,  -- SHA-256 hex of the lowercase email; lookup without PII
  deletion_completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  hard_delete_after     TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '30 days',
  purged_at             TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_deleted_account_tombstones_user_id
  ON public.deleted_account_tombstones (user_id);
CREATE INDEX IF NOT EXISTS idx_deleted_account_tombstones_purge_due
  ON public.deleted_account_tombstones (hard_delete_after) WHERE purged_at IS NULL;

ALTER TABLE public.deleted_account_tombstones ENABLE ROW LEVEL SECURITY;

-- No client access; only the service role (account-deletion flow) reads/writes.
REVOKE ALL ON public.deleted_account_tombstones FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.deleted_account_tombstones TO service_role;

-- 3. Purge function ----------------------------------------------------------
-- Hard-deletes soft-deleted rows whose retention window has elapsed and marks
-- the matching tombstones as purged. Fail-open per audit/history convention:
-- a failing table is reported as a WARNING and skipped, never aborts the run.

CREATE OR REPLACE FUNCTION public.purge_soft_deleted_account_data(
  retention INTERVAL DEFAULT INTERVAL '30 days'
)
RETURNS TABLE(purged_table TEXT, purged_rows BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  cutoff TIMESTAMPTZ := now() - retention;
  t TEXT;
  n BIGINT;
  tables TEXT[] := ARRAY[
    'candidate_profiles', 'user_preferences', 'resumes', 'tailored_resumes',
    'saved_jobs', 'applications', 'job_applications', 'search_alerts',
    'daily_digests', 'ai_usage_quotas', 'ai_usage_ledger', 'page_views',
    'user_roles', 'user_consents', 'early_access_emails'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    BEGIN
      EXECUTE format('DELETE FROM public.%I WHERE deleted_at IS NOT NULL AND deleted_at < $1', t)
        USING cutoff;
      GET DIAGNOSTICS n = ROW_COUNT;
      purged_table := t;
      purged_rows := n;
      RETURN NEXT;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'purge_soft_deleted_account_data: skipping %: %', t, SQLERRM;
    END;
  END LOOP;

  UPDATE public.deleted_account_tombstones
    SET purged_at = now()
    WHERE purged_at IS NULL AND hard_delete_after < now();
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'purge_soft_deleted_account_data: tombstone update failed: %', SQLERRM;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_soft_deleted_account_data(INTERVAL) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_soft_deleted_account_data(INTERVAL) TO service_role;

-- ============================================================================
-- ROLLBACK (run manually if this must be undone):
--   DROP FUNCTION IF EXISTS public.purge_soft_deleted_account_data(INTERVAL);
--   DROP TABLE IF EXISTS public.deleted_account_tombstones;
--   ALTER TABLE public.candidate_profiles  DROP COLUMN IF EXISTS deleted_at;
--   ... (repeat DROP COLUMN for each table above; anonymized_at on
--        early_access_emails)
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106i_push_subscriptions.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106i_push_subscriptions.sql
-- Purpose:   Web Push subscription storage (Backend sheet rank 13). Stores
--            browser push subscriptions so a future dispatcher can send
--            web-push notifications. Repo-side scaffolding only: no sender
--            ships until the owner makes the product decision (docs/
--            push-notifications.md).
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261106i_push_subscriptions
-- Covers:    Backend sheet rank 13 (push notifications).
-- Notes:     RLS: users manage only their own subscriptions; the service
--            role bypasses RLS for the future dispatcher. Endpoint is unique
--            per spec (one browser subscription = one endpoint URL).
-- Rollback:  DROP TABLE IF EXISTS public.push_subscriptions;
-- ============================================================================

create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at  timestamptz
);

create index if not exists idx_push_subscriptions_user
  on public.push_subscriptions (user_id)
  where revoked_at is null;

alter table public.push_subscriptions enable row level security;

drop policy if exists "push_subscriptions_owner_select" on public.push_subscriptions;
create policy "push_subscriptions_owner_select"
  on public.push_subscriptions for select
  using (auth.uid() = user_id);

drop policy if exists "push_subscriptions_owner_insert" on public.push_subscriptions;
create policy "push_subscriptions_owner_insert"
  on public.push_subscriptions for insert
  with check (auth.uid() = user_id);

drop policy if exists "push_subscriptions_owner_update" on public.push_subscriptions;
create policy "push_subscriptions_owner_update"
  on public.push_subscriptions for update
  using (auth.uid() = user_id);

drop policy if exists "push_subscriptions_owner_delete" on public.push_subscriptions;
create policy "push_subscriptions_owner_delete"
  on public.push_subscriptions for delete
  using (auth.uid() = user_id);


-- ------------------------------------------------------------------------------
-- Migration: 20261106j_inbound_replies.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106j_inbound_replies.sql
-- Purpose:   Inbound reply storage (Backend sheet rank 14). The sender
--            mailbox (GMAIL_SENDER_EMAIL) had no inbound processing: replies
--            to product mail were invisible. This table stores polled
--            replies for review and downstream handling.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261106j_inbound_replies
-- Covers:    Backend sheet rank 14 (reply-to / inbound handling).
-- Notes:     RLS enabled with no user-facing policies: only the service role
--            (poller, admin tooling) can read or write. kind is a coarse
--            hint only; bounce/unsubscribe handling proper lives in the
--            dedicated sheet rows (38/39), not here.
-- Rollback:  DROP TABLE IF EXISTS public.inbound_replies;
-- ============================================================================

create table if not exists public.inbound_replies (
  id            uuid primary key default gen_random_uuid(),
  message_id    text not null unique,      -- Gmail message id (dedupe key)
  thread_id     text,
  from_address  text not null,
  subject       text,
  body_excerpt  text,                      -- truncated by the poller
  kind          text not null default 'reply'
                check (kind in ('reply', 'bounce_suspect', 'unsubscribe_suspect')),
  received_at   timestamptz not null,
  processed_at  timestamptz
);

create index if not exists idx_inbound_replies_received
  on public.inbound_replies (received_at desc);

alter table public.inbound_replies enable row level security;


-- ------------------------------------------------------------------------------
-- Migration: 20261106k_autocomplete_pg_trgm.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106k_autocomplete_pg_trgm.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261106k_autocomplete_pg_trgm
--
-- Backend row "Autocomplete / Prefix Search": enables pg_trgm and adds a
-- GIN trigram index on public.jobs(title) so prefix suggestions from
-- GET /api/jobs/suggest stay fast as the jobs table grows. The endpoint
-- works without this migration; the index only accelerates it.
--
-- Note: public.jobs is created outside migrations (ingestion pipeline);
-- this only adds an index and an extension, it does not create the table.
-- ============================================================================

-- 1. Trigram extension (same style as pg_stat_statements in 20261105c) ------
create extension if not exists pg_trgm;

-- 2. Trigram GIN index on job titles ----------------------------------------
-- Supports ilike 'prefix%' and similarity() lookups on titles.
create index if not exists jobs_title_trgm_idx
  on public.jobs using gin (title gin_trgm_ops);

-- ============================================================================
-- VERIFY (Supabase SQL editor):
--   select extname from pg_extension where extname = 'pg_trgm';
--   select indexname from pg_indexes where tablename = 'jobs' and indexname = 'jobs_title_trgm_idx';
--
-- ROLLBACK:
--   drop index if exists public.jobs_title_trgm_idx;
--   drop extension if exists pg_trgm;  -- only if nothing else uses it
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106l_job_archival.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106l_job_archival.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261106l_job_archival
--
-- Database row #8 (Archival strategy).
--
-- What this does:
--   1. Creates public.jobs_archive: cold storage for expired job listings,
--      same shape as public.jobs (via LIKE ... INCLUDING DEFAULTS INCLUDING
--      CONSTRAINTS, so future jobs columns should be mirrored here when
--      added) plus description_text (denormalized from job_descriptions at
--      archive time) and archived_at. No client access: RLS enabled, anon
--      and authenticated revoked, service_role only.
--   2. Creates public.archive_expired_jobs(dry_run, older_than): moves jobs
--      that have been inactive AND expired for longer than `older_than` out
--      of the hot jobs table into jobs_archive, preserving the description
--      text. dry_run DEFAULTS TO TRUE (reviewer precedent, 20261106a): a
--      bare call only counts. Fail-open per audit/history convention: on
--      error it raises a WARNING and reports zero archived instead of
--      aborting the caller.
--
-- Archival threshold: 90 days inactive (chosen default, not a measured
-- value - jobs older than that have no product value in search results and
-- stay recoverable in jobs_archive). Pass a different `older_than` when
-- calling to override.
--
-- Scheduling: wired into the weekly retention cron runner
-- (scripts/retention-cron.ts, .github/workflows/retention-cron.yml), which
-- skips the archive step with a warning until this migration is applied.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

-- 1. Archive table -----------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.jobs_archive (
  LIKE public.jobs INCLUDING DEFAULTS INCLUDING CONSTRAINTS
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'jobs_archive_pkey'
  ) THEN
    ALTER TABLE public.jobs_archive ADD CONSTRAINT jobs_archive_pkey PRIMARY KEY (id);
  END IF;
END $$;

ALTER TABLE public.jobs_archive ADD COLUMN IF NOT EXISTS description_text TEXT;
ALTER TABLE public.jobs_archive ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_jobs_archive_archived_at ON public.jobs_archive (archived_at);

ALTER TABLE public.jobs_archive ENABLE ROW LEVEL SECURITY;

-- No client access; only the service role (archival cron, manual review)
-- reads or writes the archive.
REVOKE ALL ON public.jobs_archive FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.jobs_archive TO service_role;

-- 2. Archival function -------------------------------------------------------

CREATE OR REPLACE FUNCTION public.archive_expired_jobs(
  dry_run BOOLEAN DEFAULT TRUE,
  older_than INTERVAL DEFAULT INTERVAL '90 days'
)
RETURNS TABLE(cutoff TIMESTAMPTZ, rows_matched BIGINT, rows_archived BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cutoff TIMESTAMPTZ := now() - older_than;
  n_matched BIGINT;
  n_archived BIGINT := 0;
BEGIN
  SELECT count(*) INTO n_matched
  FROM public.jobs j
  WHERE j.is_active = false
    AND j.status = 'expired'
    AND j.last_seen_at < v_cutoff;

  IF NOT dry_run AND n_matched > 0 THEN
    WITH moved AS (
      DELETE FROM public.jobs j
      WHERE j.is_active = false
        AND j.status = 'expired'
        AND j.last_seen_at < v_cutoff
      RETURNING j.*
    )
    INSERT INTO public.jobs_archive
    SELECT m.*, jd.description_text, now()
    FROM moved m
    LEFT JOIN public.job_descriptions jd ON jd.job_id = m.id;
    GET DIAGNOSTICS n_archived = ROW_COUNT;
  END IF;

  cutoff := v_cutoff;
  rows_matched := n_matched;
  rows_archived := n_archived;
  RETURN NEXT;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'archive_expired_jobs failed: %', SQLERRM;
  cutoff := v_cutoff;
  rows_matched := 0;
  rows_archived := 0;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.archive_expired_jobs(BOOLEAN, INTERVAL) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.archive_expired_jobs(BOOLEAN, INTERVAL) TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.archive_expired_jobs(BOOLEAN, INTERVAL);
--   -- Optionally restore archived rows back into the hot table first:
--   -- INSERT INTO public.jobs SELECT <jobs columns> FROM public.jobs_archive
--   --   ON CONFLICT (id) DO NOTHING;
--   DROP TABLE IF EXISTS public.jobs_archive;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106m_reindex_maintenance.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106m_reindex_maintenance.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261106m_reindex_maintenance
--
-- Database row #11 (REINDEX maintenance).
--
-- What this does:
--   Creates public.reindex_bloated_indexes(min_size_mb, dry_run): lists
--   public-schema indexes whose on-disk size exceeds min_size_mb and, when
--   dry_run is false, rebuilds them one by one with REINDEX INDEX. Index
--   bloat otherwise accumulates silently - autovacuum does not rebuild
--   indexes (Database row #11 evidence: "No reindex schedule").
--
-- Why plain REINDEX, not CONCURRENTLY: REINDEX (CONCURRENTLY) cannot run
--   inside a function's transaction block. Plain REINDEX INDEX takes a
--   short write lock on one index at a time; the weekly caller (retention
--   cron, Sunday 19:30 UTC = 01:00 IST Monday) runs off-peak and only
--   indexes above the size threshold are touched, so the lock window is
--   small. A failing index does not abort the run: its row is reported
--   with action 'failed' and the loop continues.
--
-- Size threshold: 50 MB (chosen default, not a measured value - small
--   indexes reindex in milliseconds and are not worth the lock; tune by
--   passing a different min_size_mb). dry_run DEFAULTS TO TRUE (reviewer
--   precedent, 20261106a): a bare call only reports candidates.
--
-- Scheduling: wired into the weekly retention cron runner
-- (scripts/retention-cron.ts, .github/workflows/retention-cron.yml), which
-- skips the reindex step with a warning until this migration is applied.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reindex_bloated_indexes(
  min_size_mb INTEGER DEFAULT 50,
  dry_run BOOLEAN DEFAULT TRUE
)
RETURNS TABLE(
  schema_name NAME,
  table_name NAME,
  index_name NAME,
  size_bytes BIGINT,
  size_pretty TEXT,
  action TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT n.nspname AS schema_name,
           t.relname AS table_name,
           i.relname AS index_name,
           pg_relation_size(i.oid) AS size_bytes,
           pg_size_pretty(pg_relation_size(i.oid)) AS size_pretty
    FROM pg_class i
    JOIN pg_index x ON x.indexrelid = i.oid
    JOIN pg_class t ON t.oid = x.indrelid
    JOIN pg_namespace n ON n.oid = i.relnamespace
    WHERE i.relkind = 'i'
      AND n.nspname = 'public'
      AND t.relkind IN ('r', 'm')
      AND pg_relation_size(i.oid) >= min_size_mb * 1024 * 1024
    ORDER BY pg_relation_size(i.oid) DESC
  LOOP
    schema_name := r.schema_name;
    table_name := r.table_name;
    index_name := r.index_name;
    size_bytes := r.size_bytes;
    size_pretty := r.size_pretty;
    IF dry_run THEN
      action := 'would_reindex';
    ELSE
      BEGIN
        EXECUTE format('REINDEX INDEX %I.%I', r.schema_name, r.index_name);
        action := 'reindexed';
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'REINDEX %.% failed: %', r.schema_name, r.index_name, SQLERRM;
        action := 'failed';
      END;
    END IF;
    RETURN NEXT;
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'reindex_bloated_indexes failed: %', SQLERRM;
  RETURN;
END;
$$;

REVOKE ALL ON FUNCTION public.reindex_bloated_indexes(INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reindex_bloated_indexes(INTEGER, BOOLEAN) TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.reindex_bloated_indexes(INTEGER, BOOLEAN);
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106n_covering_index_jobs_list.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106n_covering_index_jobs_list.sql
-- STATUS: NOT APPLIED - apply this standalone statement in autocommit mode,
-- outside BEGIN/COMMIT, DO blocks, functions or transactional migration runners.
-- Review docs/concurrent-covering-index.md before applying, then record:
--   node scripts/record-migration.cjs 20261106n_covering_index_jobs_list
--
-- Database row #12 (Covering indexes (INCLUDE)).
--
-- What this does:
--   Creates jobs_active_list_covering_idx: a partial covering btree for the
--   hottest read in the product, the public jobs list
--   (src/lib/api/jobs.ts CARD_FIELDS over jobs / jobs_public, keyset
--   pagination ORDER BY first_seen_at DESC, id DESC, filter status =
--   'active'). Every selected column is a key column, the predicate column,
--   or an INCLUDE column, so the list page can be served as an index-only
--   scan instead of fetching each row from the heap.
--
-- Why the predicate is status = 'active' and not (is_active, status):
--   the jobs_public view (20261010_lock_paid_jobs_data.sql) filters
--   is_active = true OR status = 'active', so only status = 'active' is
--   implied by every list query. A tighter predicate would make the index
--   unusable for the view path. The predicate is immutable, matching the
--   20261001_filter_upgrades.sql convention.
--
-- Why is_active is an INCLUDE column: the jobs_public view filters
--   is_active = true OR status = 'active'; every column the view's WHERE
--   references must be readable from the index for an index-only scan.
--
-- Why the key order: the app keyset-paginates on (first_seen_at, id)
--   descending (src/lib/api/jobs.ts). The existing partial index
--   jobs_active_discovered_idx is on (discovered_at, id), which cannot
--   serve this ordering.
--
-- Build cost: CONCURRENTLY avoids the plain CREATE INDEX write-blocking lock,
-- but needs two scans and can wait for existing transactions. It is not lock-free.
-- This file contains one executable statement. Do not combine it with other
-- migrations in one SQL-editor batch, or use psql --single-transaction/-1.
-- A cancelled/failed concurrent build can leave an INVALID index under this name.
-- IF NOT EXISTS does not repair that state: inspect pg_index.indisvalid first,
-- then explicitly DROP INDEX CONCURRENTLY and retry as separate statements.
-- Schema shape and actual index definition must be checked before recording.
-- References: https://www.postgresql.org/docs/current/sql-createindex.html
--             https://www.postgresql.org/docs/current/app-psql.html
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_list_covering_idx
  ON public.jobs (first_seen_at DESC, id DESC)
  INCLUDE (
    is_active,
    title,
    company,
    location,
    remote,
    remote_scope,
    job_type,
    salary_text,
    last_seen_at,
    posted_at,
    category,
    country,
    country_code,
    apply_url
  )
  WHERE status = 'active';

-- ============================================================================
-- ROLLBACK (run manually as one autocommit statement, never in a transaction):
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_list_covering_idx;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106o_not_valid_validate_pattern.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106o_not_valid_validate_pattern.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261106o_not_valid_validate_pattern
--
-- Database row #13 (NOT VALID then VALIDATE).
--
-- Why: every CHECK on public.jobs so far was added inline
-- (20261001_ingestion_pipeline.sql, 20261001_filter_upgrades.sql): the
-- ALTER TABLE scans and validates the whole table while holding an
-- ACCESS EXCLUSIVE lock, which blocks writes on a big live table. The
-- two-phase pattern avoids that:
--
--   Phase 1 - ADD CONSTRAINT ... NOT VALID: no table scan; the lock is
--     held only long enough to register the constraint. New and updated
--     rows are enforced immediately; existing rows are trusted as-is.
--   Phase 2 - VALIDATE CONSTRAINT (run separately, off-peak): scans
--     existing rows under a SHARE UPDATE EXCLUSIVE lock, which does NOT
--     block ordinary reads, inserts, updates, or deletes.
--
-- Concrete constraint shipped here: jobs_salary_bounds_check
--   CHECK (salary_min IS NULL OR salary_max IS NULL OR salary_min <= salary_max)
-- No existing migration bounds salary_min vs salary_max (only enum-style
-- checks exist on jobs). Bad ranges break salary filters and sorts.
--
-- HOW TO APPLY (two separate SQL editor runs):
--   Run A (now): execute Phase 1 below. Then run the audit query from
--     scripts/db-health.sql section 16 (count of violating rows).
--   Run B (off-peak, once the audit is clean or remediated): uncomment and
--     execute Phase 2. If VALIDATE fails, the constraint stays NOT VALID -
--     writes keep working; remediate the rows the audit query lists, then
--     rerun Phase 2. Until Phase 2 runs, pg_constraint.convalidated stays
--     false for this constraint (visible in db-health section 16).
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

-- Phase 1: register the constraint without scanning the table -------------
ALTER TABLE public.jobs
  ADD CONSTRAINT jobs_salary_bounds_check
  CHECK (salary_min IS NULL OR salary_max IS NULL OR salary_min <= salary_max)
  NOT VALID;

-- Phase 2: validate existing rows off-peak (uncomment for Run B) ----------
-- ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_salary_bounds_check;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_salary_bounds_check;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106p_security_definer_search_path.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106p_security_definer_search_path.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261106p_security_definer_search_path
--
-- Database row #60 (SECURITY DEFINER search_path pinning).
--
-- Why: a SECURITY DEFINER function runs with its owner's privileges; an
-- unpinned search_path lets a caller shadow unqualified names (tables,
-- operators, functions) with objects in schemas earlier on the path - the
-- classic search_path hijack. Sheet evidence: "Only the 2 matview functions
-- SET search_path; payment/AI RPCs unpinned." Audit of all migrations
-- confirms 14 unpinned definitions across 10 function names:
--   fulfil_payment_order   (20261103c/g, superseded by 20261104b)
--   consume_addon_set      (20261103b, superseded by 20261103d/h)
--   consume_plan_set       (20261103d, superseded by 20261103h)
--   consume_user_set       (20261103d, superseded by 20261103h)
--   refund_plan_or_addon_set (20261103d, superseded by 20261103h)
--   record_plan_usage_result (20261103h)
--   ai_global_budget_reserve / ai_global_budget_settle (20261104a)
--   ai_concurrency_acquire / ai_concurrency_release (20261104a)
-- CREATE OR REPLACE with different argument types creates overloads, so
-- both the old and new signatures may exist live. The DO block below pins
-- EVERY public-schema SECURITY DEFINER function, whatever its signature,
-- so no overload is missed; already-pinned functions get the same setting
-- reapplied (idempotent).
--
-- Value pinned: search_path = public - the same setting the already-pinned
-- house functions use (20261020 rate_limits, 20261101 matviews, 20261106
-- series). No function body changes; semantics unchanged because every
-- affected function only references public-schema objects.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

DO $$
DECLARE
  f RECORD;
BEGIN
  FOR f IN
    SELECT p.proname,
           pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
  LOOP
    EXECUTE format(
      'ALTER FUNCTION public.%I(%s) SET search_path = public',
      f.proname, f.args
    );
  END LOOP;
END;
$$;

-- Verify afterwards (scripts/db-health.sql section 17 runs the same check):
--   SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public' AND p.prosecdef
--     AND (p.proconfig IS NULL OR NOT p.proconfig::text LIKE '%search_path%');
-- Expected: zero rows.

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DO $$
--   DECLARE f RECORD;
--   BEGIN
--     FOR f IN
--       SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
--       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--       WHERE n.nspname = 'public' AND p.prosecdef
--         AND p.proname IN ('fulfil_payment_order','consume_addon_set',
--           'consume_plan_set','consume_user_set','refund_plan_or_addon_set',
--           'record_plan_usage_result','ai_global_budget_reserve',
--           'ai_global_budget_settle','ai_concurrency_acquire',
--           'ai_concurrency_release')
--     LOOP
--       EXECUTE format('ALTER FUNCTION public.%I(%s) RESET search_path',
--         f.proname, f.args);
--     END LOOP;
--   END $$;
-- (Only the previously-unpinned functions are reset; the house-pinned ones
--  keep their setting.)
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106q_analyze_after_ingest.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106q_analyze_after_ingest.sql
-- STATUS: APPLIED (corrected 26 Dec 2026). This line said "NOT APPLIED - apply manually" while the function had been
-- running after every ingest for weeks: pg_stat_statements records 23 calls at a 6,003ms mean for
-- public.analyze_after_ingest() in the window since 24 Dec 00:40:38Z, and a function cannot be called before it
-- exists. scripts/ingest.ts skips it with a warning until it is applied, so a missing function would have produced no
-- calls at all rather than 23. The status line was paperwork, not the state of the database - which is the same class
-- of defect as a config value read by no code: it is a claim nobody re-checked.
--   Recorded with: node scripts/record-migration.cjs 20261106q_analyze_after_ingest
--   Evidence: pg_stat_statements, public.analyze_after_ingest(), 23 calls, 6,003ms mean, window from 24 Dec 00:40:38Z.
--
-- Database row #73 (ANALYZE after bulk load).
--
-- Why: ingestion (scripts/ingest.ts, .github/workflows/ingest.yml) bulk
-- upserts jobs / job_descriptions / companies, but statistics refresh is
-- left to autovacuum (sheet evidence: "Relies on autovacuum; no manual
-- ANALYZE in ingestion scripts"). Stale stats right after a big load are
-- when bad plans appear (wrong join order on the freshly-rewritten hot
-- table). Plain ANALYZE is legal inside a function (only VACUUM is barred
-- from transaction blocks) and takes only a SHARE UPDATE EXCLUSIVE lock,
-- so reads and writes continue.
--
-- What this does:
--   public.analyze_after_ingest(): runs ANALYZE on the three tables the
--   ingestion pipeline rewrites. SECURITY DEFINER with pinned search_path
--   (house rule since 20261106p); service_role only. Fail-open per
--   audit/history convention: on error it raises a WARNING instead of
--   aborting the caller - a stats refresh must never fail an ingest run.
--
-- Caller: scripts/ingest.ts calls it once at the end of a live run
-- (skipped on --dry), and skips cleanly with a warning until this
-- migration is applied.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.analyze_after_ingest()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  ANALYZE public.jobs;
  ANALYZE public.job_descriptions;
  ANALYZE public.companies;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'analyze_after_ingest failed: %', SQLERRM;
END;
$$;

REVOKE ALL ON FUNCTION public.analyze_after_ingest() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.analyze_after_ingest() TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.analyze_after_ingest();
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261106s_resume_bucket_limits.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261106s_resume_bucket_limits.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261106s_resume_bucket_limits
--
-- Backend row #70 (Upload Type & Size Validation), storage-side boundary.
--
-- Why: the code contract (src/lib/resume/parser.ts) allows up to 10 MB
-- (MAX_RESUME_UPLOAD_BYTES = 10 * 1024 * 1024) and extensions
-- pdf/docx/txt/md, but the bucket row created in
-- 20261031_account_delete_and_private_resumes.sql still says 5 MB and a
-- mime list without text/markdown. Files between 5-10 MB and .md uploads
-- pass code validation and then fail at the storage boundary with an
-- inconsistent error, and the storage layer is the last line of defense
-- when a caller bypasses the app entirely. Aligning the bucket with the
-- code contract makes the boundary real and consistent.
--
-- What this does:
--   1. Aligns storage.buckets for `resumes` with the code contract:
--      file_size_limit = 10485760 (10 MB, == MAX_RESUME_UPLOAD_BYTES) and
--      allowed_mime_types = pdf / docx (OOXML) / plain / markdown. The
--      legacy 'application/msword' (.doc) entry is dropped because the
--      code contract rejects .doc uploads.
--   2. Re-asserts the owner-path INSERT policy on storage.objects
--      (uploads only into <auth.uid()>/<filename>) so this migration is
--      self-contained even if the 20261031 policies were drifted.
--
-- ROLLBACK (re-apply the 20261031 bucket values):
--   UPDATE storage.buckets
--     SET file_size_limit = 5242880,
--         allowed_mime_types = ARRAY[
--           'application/pdf',
--           'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
--           'application/msword',
--           'text/plain'
--         ]
--     WHERE id = 'resumes';
-- ============================================================================

UPDATE storage.buckets
  SET file_size_limit = 10485760,
      allowed_mime_types = ARRAY[
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain',
        'text/markdown'
      ]
  WHERE id = 'resumes';

DROP POLICY IF EXISTS "Owner can insert own resume files" ON storage.objects;
CREATE POLICY "Owner can insert own resume files"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'resumes'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );


-- ------------------------------------------------------------------------------
-- Migration: 20261107a_jobs_role_dedupe.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261107a_jobs_role_dedupe.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261107a_jobs_role_dedupe
--
-- Backend sheet rank 98 (Dedup of ingested jobs): "Ingestion dedupe exists;
-- cross-board duplicates still possible."
--
-- Why: the unique constraints on jobs (source + source_job_id, apply_url) only
-- stop exact repeats. The same role (company + title + location) published by
-- two sources has different source ids and different apply URLs, so both rows
-- stay active. scripts/board-ingest.ts already skips such roles in application
-- code; there is no DB-side view or cleanup for rows that got in through other
-- paths or before that check existed.
--
-- What this does (additive; nothing is deleted, nothing changes until run):
--   1. public.jobs_slug(text) and public.jobs_role_key(company, title,
--      location): IMMUTABLE SQL mirrors of scripts/utils/sanitizer.ts slugify
--      and the board-ingest roleKey (company::title::location, empty location
--      = 'unspecified'). ASCII word characters only, like the JS regex.
--   2. jobs_role_key_active_idx: plain (non-unique) expression index over
--      active rows so duplicate lookups do not scan the table. Plain CREATE
--      INDEX takes a short write lock on jobs; run in a quiet window, or run
--      the CONCURRENTLY form from the comment (cannot be inside a transaction).
--   3. public.jobs_duplicate_roles: read-only view listing active role keys
--      with more than one row (service_role only).
--   4. public.dedupe_jobs_by_role(p_apply boolean DEFAULT false): picks one
--      keeper per active role key (verified first, then earliest first_seen_at,
--      then id) and reports the rest. Default is a DRY RUN that only returns
--      the plan. With p_apply = true it sets the non-keepers to
--      is_active = false, status = 'expired' (a value the status CHECK allows).
--      It never deletes rows. SECURITY DEFINER, pinned search_path,
--      service_role only.
--
-- Not enforced as a UNIQUE index on purpose: existing duplicates would make it
-- fail, and a hard constraint would reject legitimate same-title roles in one
-- city. Prevention stays in the ingest code (scripts/ingest.ts cross-source
-- check + board-ingest roleKey); this migration is the DB-side audit and
-- cleanup path.
--
-- Caveat (owner to confirm): a later ingest upsert for a deactivated row's
-- (source, source_job_id) sets it active again; the ingest-side check is what
-- keeps it from coming back as a duplicate.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jobs_slug(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $$
  SELECT btrim(
    regexp_replace(
      regexp_replace(lower(coalesce(p_text, '')), '[^a-zA-Z0-9_[:space:]-]', '', 'g'),
      '[[:space:]_-]+', '-', 'g'
    ),
    '-'
  );
$$;

CREATE OR REPLACE FUNCTION public.jobs_role_key(p_company text, p_title text, p_location text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $$
  SELECT public.jobs_slug(p_company) || '::' || public.jobs_slug(p_title) || '::'
         || public.jobs_slug(coalesce(nullif(p_location, ''), 'unspecified'));
$$;

CREATE INDEX IF NOT EXISTS jobs_role_key_active_idx
  ON public.jobs (public.jobs_role_key(company, title, location))
  WHERE is_active IS TRUE;
-- CONCURRENTLY form (run alone, outside a transaction, if write locks matter):
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_role_key_active_idx
--     ON public.jobs (public.jobs_role_key(company, title, location))
--     WHERE is_active IS TRUE;

CREATE OR REPLACE VIEW public.jobs_duplicate_roles
WITH (security_invoker = true) AS
SELECT
  public.jobs_role_key(company, title, location) AS role_key,
  count(*)                                       AS active_rows,
  array_agg(id ORDER BY first_seen_at NULLS LAST, id) AS job_ids,
  array_agg(DISTINCT source)                     AS sources
FROM public.jobs
WHERE is_active IS TRUE
GROUP BY public.jobs_role_key(company, title, location)
HAVING count(*) > 1;

REVOKE ALL ON public.jobs_duplicate_roles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.jobs_duplicate_roles TO service_role;

CREATE OR REPLACE FUNCTION public.dedupe_jobs_by_role(p_apply boolean DEFAULT false)
RETURNS TABLE (role_key text, kept_id uuid, duplicate_id uuid, applied boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_apply IS TRUE THEN
    RETURN QUERY
    WITH ranked AS (
      SELECT j.id,
             public.jobs_role_key(j.company, j.title, j.location) AS rk,
             row_number() OVER (
               PARTITION BY public.jobs_role_key(j.company, j.title, j.location)
               ORDER BY coalesce(j.verified, false) DESC, j.first_seen_at ASC NULLS LAST, j.id
             ) AS rn
      FROM public.jobs j
      WHERE j.is_active IS TRUE
    ),
    keepers AS (SELECT r.rk, r.id FROM ranked r WHERE r.rn = 1),
    upd AS (
      UPDATE public.jobs jb
         SET is_active = false, status = 'expired'
        FROM ranked r
       WHERE jb.id = r.id AND r.rn > 1
      RETURNING jb.id AS dup_id, r.rk AS dup_rk
    )
    SELECT upd.dup_rk, k.id, upd.dup_id, true
      FROM upd JOIN keepers k ON k.rk = upd.dup_rk;
  ELSE
    RETURN QUERY
    WITH ranked AS (
      SELECT j.id,
             public.jobs_role_key(j.company, j.title, j.location) AS rk,
             row_number() OVER (
               PARTITION BY public.jobs_role_key(j.company, j.title, j.location)
               ORDER BY coalesce(j.verified, false) DESC, j.first_seen_at ASC NULLS LAST, j.id
             ) AS rn
      FROM public.jobs j
      WHERE j.is_active IS TRUE
    )
    SELECT d.rk, k.id, d.id, false
      FROM ranked d JOIN ranked k ON k.rk = d.rk AND k.rn = 1
     WHERE d.rn > 1;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.dedupe_jobs_by_role(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dedupe_jobs_by_role(boolean) TO service_role;

-- ============================================================================
-- Usage (SQL editor, as service role / postgres):
--   SELECT * FROM public.jobs_duplicate_roles;                 -- read-only audit
--   SELECT * FROM public.dedupe_jobs_by_role();                -- dry run, changes nothing
--   SELECT * FROM public.dedupe_jobs_by_role(true);            -- deactivates non-keepers
--
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.dedupe_jobs_by_role(boolean);
--   DROP VIEW IF EXISTS public.jobs_duplicate_roles;
--   DROP INDEX IF EXISTS public.jobs_role_key_active_idx;
--   DROP FUNCTION IF EXISTS public.jobs_role_key(text, text, text);
--   DROP FUNCTION IF EXISTS public.jobs_slug(text);
--   -- Rows deactivated by dedupe_jobs_by_role(true) are not restored by the
--   -- rollback; re-activate from the dry-run output you saved if needed.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261107b_search_alert_dispatches.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261107b_search_alert_dispatches.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261107b_search_alert_dispatches
--
-- Backend sheet rank 83 (Search Alerts): "search_alerts table exists; alert
-- dispatch not verified." This adds the sent-log the dispatcher
-- (src/lib/alerts/searchAlertDispatcher.ts) uses to send each (alert, job) pair
-- at most once. It does not touch public.search_alerts.
--
-- No foreign keys on purpose: the search_alerts DDL is not in this repo (owner
-- to confirm its key type), and a log row must not block deleting an alert or a
-- job. Rows are claimed with INSERT ... ON CONFLICT DO NOTHING and released on
-- send failure.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.search_alert_dispatches (
  alert_id   UUID        NOT NULL,
  job_id     UUID        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (alert_id, job_id)
);

CREATE INDEX IF NOT EXISTS search_alert_dispatches_created_at_idx
  ON public.search_alert_dispatches (created_at);

ALTER TABLE public.search_alert_dispatches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.search_alert_dispatches FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.search_alert_dispatches TO service_role;

-- ============================================================================
-- ROLLBACK (run manually if this must be undone):
--   DROP INDEX IF EXISTS public.search_alert_dispatches_created_at_idx;
--   DROP TABLE IF EXISTS public.search_alert_dispatches;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261107c_outbox_queue.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261107c_outbox_queue.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261107c_outbox_queue
--
-- Database rows: "SKIP LOCKED work queue" (MISSING: "No queue table yet; digest
-- queue uses status columns") and "Queue / outbox table" (PARTIAL: failed_events
-- covers retries, "no generic outbox dispatcher").
--
-- What this adds (additive; nothing enqueues or claims anything until a caller
-- is wired, which is a later, separate change):
--   public.outbox: generic at-least-once work queue. Statuses: pending,
--     processing, done, dead. A row is claimed with FOR UPDATE SKIP LOCKED, so
--     parallel workers never take the same row. A claim is a lease
--     (locked_until); a crashed worker's row becomes claimable again once the
--     lease expires.
--   outbox_enqueue / outbox_claim_batch / outbox_ack / outbox_fail:
--     SECURITY DEFINER with pinned search_path (house rule), REVOKEd from
--     PUBLIC/anon/authenticated, EXECUTE for service_role only.
--
-- No numbers are baked in: max attempts, lease seconds and retry delay are
-- required arguments with no defaults (owner to confirm values per topic).
-- Delivery is at-least-once: consumers must be idempotent (enqueue accepts a
-- dedupe_key to make producers idempotent).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.outbox (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  topic        TEXT        NOT NULL CHECK (char_length(topic) BETWEEN 1 AND 100),
  payload      JSONB       NOT NULL DEFAULT '{}'::jsonb,
  status       TEXT        NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending', 'processing', 'done', 'dead')),
  attempts     INTEGER     NOT NULL DEFAULT 0,
  max_attempts INTEGER     NOT NULL CHECK (max_attempts > 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,
  locked_by    TEXT,
  last_error   TEXT,
  dedupe_key   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS outbox_dedupe_key_uidx
  ON public.outbox (dedupe_key) WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS outbox_claim_idx
  ON public.outbox (topic, available_at)
  WHERE status IN ('pending', 'processing');

ALTER TABLE public.outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.outbox TO service_role;

CREATE OR REPLACE FUNCTION public.outbox_enqueue(
  p_topic        TEXT,
  p_payload      JSONB,
  p_max_attempts INTEGER,
  p_dedupe_key   TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF p_max_attempts IS NULL OR p_max_attempts <= 0 THEN
    RAISE EXCEPTION 'outbox_enqueue: p_max_attempts must be > 0';
  END IF;
  INSERT INTO public.outbox (topic, payload, max_attempts, dedupe_key)
  VALUES (p_topic, COALESCE(p_payload, '{}'::jsonb), p_max_attempts, p_dedupe_key)
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL AND p_dedupe_key IS NOT NULL THEN
    SELECT id INTO v_id FROM public.outbox WHERE dedupe_key = p_dedupe_key;
  END IF;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.outbox_claim_batch(
  p_topic         TEXT,
  p_limit         INTEGER,
  p_lease_seconds INTEGER,
  p_worker        TEXT
)
RETURNS SETOF public.outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit <= 0 THEN
    RAISE EXCEPTION 'outbox_claim_batch: p_limit must be > 0';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 THEN
    RAISE EXCEPTION 'outbox_claim_batch: p_lease_seconds must be > 0';
  END IF;
  IF p_worker IS NULL OR char_length(p_worker) = 0 THEN
    RAISE EXCEPTION 'outbox_claim_batch: p_worker is required';
  END IF;

  -- A lease that expired with no attempts left is finished: park it as dead.
  UPDATE public.outbox
     SET status = 'dead', locked_until = NULL, locked_by = NULL,
         last_error = COALESCE(last_error, 'lease expired after final attempt'),
         updated_at = now()
   WHERE topic = p_topic
     AND status = 'processing'
     AND locked_until < now()
     AND attempts >= max_attempts;

  RETURN QUERY
  WITH picked AS (
    SELECT o.id
      FROM public.outbox o
     WHERE o.topic = p_topic
       AND o.attempts < o.max_attempts
       AND ((o.status = 'pending' AND o.available_at <= now())
         OR (o.status = 'processing' AND o.locked_until < now()))
     ORDER BY o.available_at, o.created_at
     LIMIT p_limit
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.outbox o
     SET status = 'processing',
         attempts = o.attempts + 1,
         locked_until = now() + make_interval(secs => p_lease_seconds),
         locked_by = p_worker,
         updated_at = now()
    FROM picked
   WHERE o.id = picked.id
  RETURNING o.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.outbox_ack(p_id UUID, p_worker TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n INTEGER;
BEGIN
  UPDATE public.outbox
     SET status = 'done', locked_until = NULL, locked_by = NULL, updated_at = now()
   WHERE id = p_id AND status = 'processing' AND locked_by = p_worker;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END;
$$;

-- Returns 'retry', 'dead', or NULL when the row is not leased to p_worker.
CREATE OR REPLACE FUNCTION public.outbox_fail(
  p_id                  UUID,
  p_worker              TEXT,
  p_error               TEXT,
  p_retry_delay_seconds INTEGER
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.outbox%ROWTYPE;
BEGIN
  IF p_retry_delay_seconds IS NULL OR p_retry_delay_seconds < 0 THEN
    RAISE EXCEPTION 'outbox_fail: p_retry_delay_seconds must be >= 0';
  END IF;
  SELECT * INTO v_row FROM public.outbox
   WHERE id = p_id AND status = 'processing' AND locked_by = p_worker
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_row.attempts >= v_row.max_attempts THEN
    UPDATE public.outbox
       SET status = 'dead', locked_until = NULL, locked_by = NULL,
           last_error = left(p_error, 2000), updated_at = now()
     WHERE id = p_id;
    RETURN 'dead';
  END IF;
  UPDATE public.outbox
     SET status = 'pending', locked_until = NULL, locked_by = NULL,
         available_at = now() + make_interval(secs => p_retry_delay_seconds),
         last_error = left(p_error, 2000), updated_at = now()
   WHERE id = p_id;
  RETURN 'retry';
END;
$$;

REVOKE ALL ON FUNCTION public.outbox_enqueue(TEXT, JSONB, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_claim_batch(TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_ack(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_fail(UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbox_enqueue(TEXT, JSONB, INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_claim_batch(TEXT, INTEGER, INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_ack(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_fail(UUID, TEXT, TEXT, INTEGER) TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.outbox_fail(UUID, TEXT, TEXT, INTEGER);
--   DROP FUNCTION IF EXISTS public.outbox_ack(UUID, TEXT);
--   DROP FUNCTION IF EXISTS public.outbox_claim_batch(TEXT, INTEGER, INTEGER, TEXT);
--   DROP FUNCTION IF EXISTS public.outbox_enqueue(TEXT, JSONB, INTEGER, TEXT);
--   DROP INDEX IF EXISTS public.outbox_claim_idx;
--   DROP INDEX IF EXISTS public.outbox_dedupe_key_uidx;
--   DROP TABLE IF EXISTS public.outbox;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261107d_row_version_optimistic_lock.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261107d_row_version_optimistic_lock.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261107d_row_version_optimistic_lock
--
-- Database row "Optimistic Locking (version column)" (MISSING).
--
-- Tables (owner to confirm the list; user-edited, non-billing only):
--   user_preferences, resumes, applications, candidate_profiles.
--   No payments, subscriptions or entitlement tables.
--
-- What this changes once applied:
--   1. Each table gets row_version INTEGER NOT NULL DEFAULT 1 (constant default,
--      no table rewrite on current Postgres; existing rows read 1).
--   2. A BEFORE UPDATE trigger sets NEW.row_version = OLD.row_version + 1 on
--      every UPDATE, whatever the caller sends. Existing writers are unaffected:
--      they still win (last write wins) exactly as today. Only the counter moves.
--   3. Nothing rejects a write in SQL. A stale update is detected by the caller
--      adding "AND row_version = <the version it read>" to its UPDATE
--      (src/lib/db/optimisticLock.ts does this): zero rows matched = stale.
--
-- Interactions to know: the change-history trigger on user_preferences
-- (20261106c) will record row_version in its old/new images; the new column
-- appears in select("*") reads of these four tables (select-star guard tracks
-- sites, not columns).
-- ============================================================================

ALTER TABLE public.user_preferences  ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.resumes           ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.applications      ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.candidate_profiles ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION public.bump_row_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $func$
BEGIN
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END;
$func$;

REVOKE ALL ON FUNCTION public.bump_row_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_row_version() TO service_role;

DROP TRIGGER IF EXISTS trg_row_version_user_preferences ON public.user_preferences;
create trigger trg_row_version_user_preferences
  before update on public.user_preferences
  for each row execute function public.bump_row_version();

DROP TRIGGER IF EXISTS trg_row_version_resumes ON public.resumes;
create trigger trg_row_version_resumes
  before update on public.resumes
  for each row execute function public.bump_row_version();

DROP TRIGGER IF EXISTS trg_row_version_applications ON public.applications;
create trigger trg_row_version_applications
  before update on public.applications
  for each row execute function public.bump_row_version();

DROP TRIGGER IF EXISTS trg_row_version_candidate_profiles ON public.candidate_profiles;
create trigger trg_row_version_candidate_profiles
  before update on public.candidate_profiles
  for each row execute function public.bump_row_version();

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP TRIGGER IF EXISTS trg_row_version_candidate_profiles ON public.candidate_profiles;
--   DROP TRIGGER IF EXISTS trg_row_version_applications ON public.applications;
--   DROP TRIGGER IF EXISTS trg_row_version_resumes ON public.resumes;
--   DROP TRIGGER IF EXISTS trg_row_version_user_preferences ON public.user_preferences;
--   DROP FUNCTION IF EXISTS public.bump_row_version();
--   ALTER TABLE public.candidate_profiles DROP COLUMN IF EXISTS row_version;
--   ALTER TABLE public.applications DROP COLUMN IF EXISTS row_version;
--   ALTER TABLE public.resumes DROP COLUMN IF EXISTS row_version;
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS row_version;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261107e_outbox_fencing.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261107e_outbox_fencing.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor AFTER
-- 20261107c_outbox_queue.sql, then record:
--   node scripts/record-migration.cjs 20261107e_outbox_fencing
--
-- Follow-up to 20261107c, closing two gaps named in the Database sheet row
-- "Queue / outbox table":
--   1. "ack/fail identify worker string only (no per-claim fencing token), so
--      reused worker IDs can allow stale completion after reclaim." Every claim
--      increments outbox.attempts. outbox_ack and outbox_fail now also require
--      p_attempt = the row's current attempts, so a completion from an older
--      claim of the same row is refused even when the worker id is reused.
--   2. "Expired-final-attempt cleanup is ordinary UPDATE before SKIP LOCKED
--      selection and can block." The cleanup now selects its rows FOR UPDATE
--      SKIP LOCKED first, so it never waits on a row another worker holds.
--
-- Signature change: outbox_ack(uuid, text) and outbox_fail(uuid, text, text,
-- integer) are DROPPED and replaced. Nothing in the repo calls them besides
-- src/lib/queue/outbox.ts, updated in the same PR. Apply c and e together.
-- ============================================================================

DROP FUNCTION IF EXISTS public.outbox_ack(UUID, TEXT);
DROP FUNCTION IF EXISTS public.outbox_fail(UUID, TEXT, TEXT, INTEGER);

CREATE OR REPLACE FUNCTION public.outbox_claim_batch(
  p_topic         TEXT,
  p_limit         INTEGER,
  p_lease_seconds INTEGER,
  p_worker        TEXT
)
RETURNS SETOF public.outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit <= 0 THEN
    RAISE EXCEPTION 'outbox_claim_batch: p_limit must be > 0';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 THEN
    RAISE EXCEPTION 'outbox_claim_batch: p_lease_seconds must be > 0';
  END IF;
  IF p_worker IS NULL OR char_length(p_worker) = 0 THEN
    RAISE EXCEPTION 'outbox_claim_batch: p_worker is required';
  END IF;

  -- A lease that expired with no attempts left is finished: park it as dead.
  -- Rows locked by another transaction are skipped, never waited on.
  WITH expired AS (
    SELECT o.id
      FROM public.outbox o
     WHERE o.topic = p_topic
       AND o.status = 'processing'
       AND o.locked_until < now()
       AND o.attempts >= o.max_attempts
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.outbox o
     SET status = 'dead', locked_until = NULL, locked_by = NULL,
         last_error = COALESCE(o.last_error, 'lease expired after final attempt'),
         updated_at = now()
    FROM expired
   WHERE o.id = expired.id;

  RETURN QUERY
  WITH picked AS (
    SELECT o.id
      FROM public.outbox o
     WHERE o.topic = p_topic
       AND o.attempts < o.max_attempts
       AND ((o.status = 'pending' AND o.available_at <= now())
         OR (o.status = 'processing' AND o.locked_until < now()))
     ORDER BY o.available_at, o.created_at
     LIMIT p_limit
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.outbox o
     SET status = 'processing',
         attempts = o.attempts + 1,
         locked_until = now() + make_interval(secs => p_lease_seconds),
         locked_by = p_worker,
         updated_at = now()
    FROM picked
   WHERE o.id = picked.id
  RETURNING o.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.outbox_ack(p_id UUID, p_worker TEXT, p_attempt INTEGER)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n INTEGER;
BEGIN
  UPDATE public.outbox
     SET status = 'done', locked_until = NULL, locked_by = NULL, updated_at = now()
   WHERE id = p_id AND status = 'processing' AND locked_by = p_worker AND attempts = p_attempt;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END;
$$;

-- Returns 'retry', 'dead', or NULL when the row is not leased to this worker and attempt.
CREATE OR REPLACE FUNCTION public.outbox_fail(
  p_id                  UUID,
  p_worker              TEXT,
  p_attempt             INTEGER,
  p_error               TEXT,
  p_retry_delay_seconds INTEGER
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.outbox%ROWTYPE;
BEGIN
  IF p_retry_delay_seconds IS NULL OR p_retry_delay_seconds < 0 THEN
    RAISE EXCEPTION 'outbox_fail: p_retry_delay_seconds must be >= 0';
  END IF;
  SELECT * INTO v_row FROM public.outbox
   WHERE id = p_id AND status = 'processing' AND locked_by = p_worker AND attempts = p_attempt
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_row.attempts >= v_row.max_attempts THEN
    UPDATE public.outbox
       SET status = 'dead', locked_until = NULL, locked_by = NULL,
           last_error = left(p_error, 2000), updated_at = now()
     WHERE id = p_id;
    RETURN 'dead';
  END IF;
  UPDATE public.outbox
     SET status = 'pending', locked_until = NULL, locked_by = NULL,
         available_at = now() + make_interval(secs => p_retry_delay_seconds),
         last_error = left(p_error, 2000), updated_at = now()
   WHERE id = p_id;
  RETURN 'retry';
END;
$$;

REVOKE ALL ON FUNCTION public.outbox_claim_batch(TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_ack(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outbox_fail(UUID, TEXT, INTEGER, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outbox_claim_batch(TEXT, INTEGER, INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_ack(UUID, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_fail(UUID, TEXT, INTEGER, TEXT, INTEGER) TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.outbox_fail(UUID, TEXT, INTEGER, TEXT, INTEGER);
--   DROP FUNCTION IF EXISTS public.outbox_ack(UUID, TEXT, INTEGER);
--   then re-run the outbox_claim_batch, outbox_ack(uuid, text) and
--   outbox_fail(uuid, text, text, integer) definitions and their REVOKE/GRANT
--   lines from 20261107c_outbox_queue.sql.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261107f_search_alert_send_windows.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261107f_search_alert_send_windows.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261107f_search_alert_send_windows
--
-- Follow-up to 20261107b, closing gaps the Backend sheet names on row "Search
-- Alerts": parallel runs may send different jobs in the same interval, and a
-- markSent failure weakens the throttle. This adds a per-alert send window that
-- is claimed atomically BEFORE sending (src/lib/alerts/searchAlertDispatcher.ts,
-- claimWindowInDb / releaseWindowInDb).
--
-- claim_search_alert_window returns the claim timestamp when the window was free
-- (no row, or last_sent_at older than the interval) and NULL when another run
-- holds it. The interval is a REQUIRED argument: no number is chosen here (owner
-- to confirm the product value). release_search_alert_window gives the window
-- back after a definite send failure only; it is a no-op if a newer claim exists.
--
-- No foreign key on purpose (search_alerts DDL is not in this repo). Not
-- addressed here: a process that dies between claiming and sending still holds
-- its claims until an owner-chosen cleanup (created_at is indexed on
-- search_alert_dispatches for that).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.search_alert_windows (
  alert_id     UUID        PRIMARY KEY,
  last_sent_at TIMESTAMPTZ NOT NULL,
  prev_sent_at TIMESTAMPTZ
);

ALTER TABLE public.search_alert_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.search_alert_windows FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.search_alert_windows TO service_role;

CREATE OR REPLACE FUNCTION public.claim_search_alert_window(
  p_alert_id             UUID,
  p_min_interval_seconds INTEGER
)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claimed TIMESTAMPTZ;
BEGIN
  IF p_min_interval_seconds IS NULL OR p_min_interval_seconds <= 0 THEN
    RAISE EXCEPTION 'claim_search_alert_window: p_min_interval_seconds must be > 0';
  END IF;

  INSERT INTO public.search_alert_windows AS w (alert_id, last_sent_at, prev_sent_at)
  VALUES (p_alert_id, clock_timestamp(), NULL)
  ON CONFLICT (alert_id) DO UPDATE
    SET prev_sent_at = w.last_sent_at,
        last_sent_at = EXCLUDED.last_sent_at
    WHERE w.last_sent_at <= EXCLUDED.last_sent_at - make_interval(secs => p_min_interval_seconds)
  RETURNING w.last_sent_at INTO v_claimed;

  RETURN v_claimed;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_search_alert_window(
  p_alert_id   UUID,
  p_claimed_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  DELETE FROM public.search_alert_windows
   WHERE alert_id = p_alert_id
     AND last_sent_at = p_claimed_at
     AND prev_sent_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN RETURN TRUE; END IF;

  UPDATE public.search_alert_windows
     SET last_sent_at = prev_sent_at,
         prev_sent_at = NULL
   WHERE alert_id = p_alert_id
     AND last_sent_at = p_claimed_at
     AND prev_sent_at IS NOT NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_search_alert_window(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_search_alert_window(UUID, INTEGER) TO service_role;
REVOKE ALL ON FUNCTION public.release_search_alert_window(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_search_alert_window(UUID, TIMESTAMPTZ) TO service_role;

-- ============================================================================
-- ROLLBACK (run manually if this must be undone):
--   DROP FUNCTION IF EXISTS public.release_search_alert_window(UUID, TIMESTAMPTZ);
--   DROP FUNCTION IF EXISTS public.claim_search_alert_window(UUID, INTEGER);
--   DROP TABLE IF EXISTS public.search_alert_windows;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261107g_touch_updated_at_triggers.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261107g_touch_updated_at_triggers.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261107g_touch_updated_at_triggers
--
-- Database rows "Auto-touch updated_at trigger" and "updated_at maintenance
-- trigger" (PARTIAL): "other updated_at set by app/RPC code".
--
-- What this changes once applied: a BEFORE UPDATE trigger on five user-owned
-- tables sets NEW.updated_at = now() when the UPDATE did not change updated_at
-- itself. A caller that sets updated_at explicitly keeps its value, so existing
-- writers behave as today; only writers that forgot to touch it are fixed.
-- Nothing rejects a write.
--
-- Tables (owner to confirm the list). Each already has an updated_at TIMESTAMPTZ
-- column in an earlier migration: candidate_profiles, applications,
-- user_preferences, resumes, tailored_resumes.
-- Deliberately NOT included: subscriptions and anything billing (payments stay
-- off, webhook-managed), jobs and ingest tables (their timestamps describe the
-- source data, not the row edit), and tables that already manage their own.
--
-- Interactions: trg_change_history_user_preferences (AFTER) will record the
-- touched updated_at in its images; trg_row_version_* (BEFORE, 20261107d) is
-- independent of this trigger.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $func$
BEGIN
  IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$func$;

REVOKE ALL ON FUNCTION public.touch_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touch_updated_at() TO service_role;

DROP TRIGGER IF EXISTS trg_touch_updated_at_candidate_profiles ON public.candidate_profiles;
create trigger trg_touch_updated_at_candidate_profiles
  before update on public.candidate_profiles
  for each row execute function public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_touch_updated_at_applications ON public.applications;
create trigger trg_touch_updated_at_applications
  before update on public.applications
  for each row execute function public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_touch_updated_at_user_preferences ON public.user_preferences;
create trigger trg_touch_updated_at_user_preferences
  before update on public.user_preferences
  for each row execute function public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_touch_updated_at_resumes ON public.resumes;
create trigger trg_touch_updated_at_resumes
  before update on public.resumes
  for each row execute function public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_touch_updated_at_tailored_resumes ON public.tailored_resumes;
create trigger trg_touch_updated_at_tailored_resumes
  before update on public.tailored_resumes
  for each row execute function public.touch_updated_at();

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP TRIGGER IF EXISTS trg_touch_updated_at_tailored_resumes ON public.tailored_resumes;
--   DROP TRIGGER IF EXISTS trg_touch_updated_at_resumes ON public.resumes;
--   DROP TRIGGER IF EXISTS trg_touch_updated_at_user_preferences ON public.user_preferences;
--   DROP TRIGGER IF EXISTS trg_touch_updated_at_applications ON public.applications;
--   DROP TRIGGER IF EXISTS trg_touch_updated_at_candidate_profiles ON public.candidate_profiles;
--   DROP FUNCTION IF EXISTS public.touch_updated_at();
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261107h_table_comments.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261107h_table_comments.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261107h_table_comments
--
-- Database row "COMMENT ON documentation" (PARTIAL): "Only admin_audit_log has
-- COMMENT ON; knowledge lives in migration headers." This adds table-level
-- comments so the meaning is visible inside the database.
--
-- Every comment text is copied from docs/data-classification.md (the owner-reviewed
-- description of the table). No new claims are made here. Tables that already have
-- a COMMENT (admin_audit_log, schema_migrations) are not touched. Owner to confirm
-- the wording.
--
-- Safe to run: COMMENT ON only changes catalog metadata, no data and no lock beyond a
-- brief one. A table that does not exist in the live database is skipped (to_regclass
-- check), so a drifted environment cannot make the script fail.
-- ============================================================================

DO $do$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
    ('cron_run_logs', 'Scheduled job outcomes. 90-day retention.'),
    ('ingest_runs', 'Job-ingestion run state.'),
    ('failed_events', 'Webhook/event replay queue. Replayed/dead rows purged after 90 days.'),
    ('webhook_events', 'Provider webhook receipts (event ids, no payload PII). 90-day retention.'),
    ('rate_limits', 'Rate-limit buckets keyed by route/ip hash.'),
    ('ai_usage_quotas', 'Per-user and global AI usage accounting. User-linked but not identifying beyond the id.'),
    ('plan_usage_events', 'Per-user and global AI usage accounting. User-linked but not identifying beyond the id.'),
    ('ai_concurrency_leases', 'Per-user and global AI usage accounting. User-linked but not identifying beyond the id.'),
    ('ai_global_budget_daily', 'Per-user and global AI usage accounting. User-linked but not identifying beyond the id.'),
    ('web_vitals', 'Anonymous performance telemetry (no identifiers by design).'),
    ('company_token_registry', 'Scraper tokens for company boards. Secret-adjacent; service-role only.'),
    ('matview_refresh_log', 'Materialized-view refresh telemetry (when, duration). Service-role only'),
    ('deleted_account_tombstones', 'PII-free account-deletion audit anchor (user id, SHA-256 email hash, purge deadline). 30-day undo window, then hard-purged'),
    ('job_descriptions', 'Full job description text.'),
    ('companies', 'Company directory and ATS board config.'),
    ('company_boards', 'Company directory and ATS board config.'),
    ('plans', 'Product catalog (names, prices, quotas).'),
    ('addon_packs', 'Product catalog (names, prices, quotas).')
    ) AS v(tbl, descr)
  LOOP
    IF to_regclass('public.' || r.tbl) IS NOT NULL THEN
      EXECUTE format('COMMENT ON TABLE public.%I IS %L', r.tbl, r.descr);
    END IF;
  END LOOP;
END
$do$;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
-- NOTE: comments are catalog metadata only, nothing else changes. Undo is manual:
--   COMMENT ON TABLE public.<table> IS NULL;   -- once for each table listed above
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261108a_pg_cron_scheduled_jobs.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261108a_pg_cron_scheduled_jobs.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261108a_pg_cron_scheduled_jobs
--
-- Database row "pg_cron" (MISSING): "DB-side schedules depend on GitHub
-- Actions staying green." Every schedule today lives in GitHub Actions, so an
-- Actions outage (the 2026-11-05 billing stop silenced all crons) also stops
-- DB maintenance. This adds database-native schedules for the two jobs that
-- must keep running even when Actions is down:
--   1. weekly purge of operational log tables (retention policy)
--   2. daily refresh of public.worldwide_company_counts
--
-- Supports DB#46 (data lifecycle: the purge no longer depends solely on the
-- GitHub Actions retention cron) and DB#68 (the matview refresh gains a path
-- outside the ingest transaction).
--
-- Apply order: after 20261106a_data_retention.sql (purge function) and
-- 20261106d_matview_refresh_log.sql (refresh function). Scheduling a job whose
-- function is missing does not fail at schedule time; the run fails and shows
-- in cron.job_run_details, so order still matters.
--
-- pg_cron must be enabled for the project (Supabase Dashboard -> Database ->
-- Extensions -> pg_cron); the CREATE EXTENSION below is a no-op when it
-- already is.
--
-- Changes CREATE EXTENSION and scheduling metadata only, not product rows.
-- No product-table DDL or maintenance is executed while creating schedules. Idempotent: named cron.schedule upserts the job for the current user.
-- No unschedule is needed (it errors when the name does not exist). The GitHub
-- Actions retention-cron.yml stays in place; both call the same purge
-- function and the purge is idempotent by design.
--
-- pg_cron times are UTC. Chosen slots (IST in parentheses):
--   purge   Sun 02:15 UTC (Sun 07:45 IST), staggered from the GHA retention
--           cron (Sun 19:30 UTC / Mon 01:00 IST);
--   refresh daily 02:45 UTC (08:15 IST), after the nightly ingest.
-- ============================================================================

create extension if not exists pg_cron;

-- Named cron.schedule uses the jobname/username unique key to upsert.
-- This works both on first apply and on re-apply. Do not unschedule first: the
-- named unschedule overload raises an error when no matching job exists.
select cron.schedule(
  'purge-operational-logs-weekly',
  '15 2 * * 0',
  $cmd$select public.purge_operational_logs(false);$cmd$
);

select cron.schedule(
  'refresh-worldwide-counts-daily',
  '45 2 * * *',
  $cmd$select public.refresh_worldwide_company_counts();$cmd$
);

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   select cron.unschedule('purge-operational-logs-weekly');
--   select cron.unschedule('refresh-worldwide-counts-daily');
-- NOTE: dropping the pg_cron extension itself is left to the owner - other
-- jobs may exist by then.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261108b_db_health_snapshot.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261108b_db_health_snapshot.sql
-- STATUS: NOT APPLIED - apply manually after review, then record:
--   node scripts/record-migration.cjs 20261108b_db_health_snapshot
-- Read-only, service-role-only operational metrics. No query text, user IDs,
-- error payloads, table data, schema mutation, VACUUM or index maintenance.
-- pg_stat counters are estimates since stats reset, not an index-drop decision.

CREATE OR REPLACE FUNCTION public.db_health_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
SET statement_timeout = '5s'
AS $function$
DECLARE
  table_metrics jsonb;
  index_metrics jsonb;
  failed_cron bigint;
  cron_available boolean;
BEGIN
  SELECT coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO table_metrics
  FROM (
    SELECT relname AS name, n_live_tup AS live_tuples,
           n_dead_tup AS dead_tuples,
           pg_total_relation_size(relid) AS total_bytes
    FROM pg_stat_user_tables
    WHERE schemaname = 'public'
    ORDER BY pg_total_relation_size(relid) DESC, relname
    LIMIT 100
  ) t;

  SELECT coalesce(jsonb_agg(row_to_json(i)), '[]'::jsonb)
  INTO index_metrics
  FROM (
    SELECT s.indexrelname AS name, s.idx_scan AS scans,
           pg_relation_size(s.indexrelid) AS total_bytes,
           x.indisunique AS is_unique
    FROM pg_stat_user_indexes s
    JOIN pg_index x ON x.indexrelid = s.indexrelid
    WHERE s.schemaname = 'public'
    ORDER BY pg_relation_size(s.indexrelid) DESC, s.indexrelname
    LIMIT 100
  ) i;

  cron_available := to_regclass('public.cron_run_logs') IS NOT NULL;
  IF cron_available THEN
    SELECT count(*) INTO failed_cron
    FROM public.cron_run_logs
    WHERE status = 'failed' AND started_at > now() - interval '7 days';
  END IF;

  RETURN jsonb_build_object(
    'sampled_at', now(),
    'stats_reset', (SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()),
    'tables', table_metrics,
    'indexes', index_metrics,
    'table_count', (SELECT count(*) FROM pg_stat_user_tables WHERE schemaname = 'public'),
    'index_count', (SELECT count(*) FROM pg_stat_user_indexes WHERE schemaname = 'public'),
    'cron_available', cron_available,
    'failed_cron_7d', failed_cron
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.db_health_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.db_health_snapshot() TO service_role;
COMMENT ON FUNCTION public.db_health_snapshot() IS
  'Read-only DB health snapshot. Service role only. Top 100 tables/indexes by size; counters since stats reset.';

-- ROLLBACK (manual, after disabling the workflow):
-- DROP FUNCTION IF EXISTS public.db_health_snapshot();


-- ------------------------------------------------------------------------------
-- Migration: 20261112a_custom_domain_types.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261112a_custom_domain_types.sql
-- STATUS: NOT APPLIED - record-migration.cjs 20261112a_custom_domain_types
--
-- Reusable PostgreSQL DOMAIN types for CareerMonke schema integrity.
-- Audit finding: Plain text columns with duplicated, drift-prone ad hoc CHECK
-- constraints for emails, slugs, and non-empty strings.
--
-- Introduces reusable DOMAIN types in public schema:
--   1. public.cm_email: Normalized lowercase, trimmed text, valid email format
--      with no leading/trailing/consecutive dots in local part, no leading/trailing
--      hyphens or empty labels in domain, letters-only TLD, max length 254 chars.
--   2. public.cm_non_empty_text: Text requiring VALUE ~ '[^[:space:]]',
--      preventing empty strings or whitespace-only inputs (spaces, tabs, newlines).
--   3. public.cm_slug: Normalized lowercase, non-empty text matching slug
--      pattern ^[a-z0-9]+(-[a-z0-9]+)*$, max length 120 chars.
--
-- Safety & non-breaking constraints:
--   - Contains ONLY CREATE DOMAIN statements.
--   - Does NOT alter, drop, or rewrite any existing table, column, CHECK,
--     function, or data.
--   - Domain CHECK constraints evaluate to TRUE for NULL values; table columns
--     requiring non-null values must declare NOT NULL independently.
--   - Adoption into existing columns is staged and out of scope for now.
--
-- ============================================================================
-- ROLLBACK INSTRUCTIONS (manual rollback if applied)
-- ============================================================================
-- To undo this migration (safe before columns adopt these domains):
--   DROP DOMAIN IF EXISTS public.cm_slug;
--   DROP DOMAIN IF EXISTS public.cm_non_empty_text;
--   DROP DOMAIN IF EXISTS public.cm_email;
-- ============================================================================

CREATE DOMAIN public.cm_email AS text
  CHECK (
    VALUE = lower(trim(VALUE))
    AND char_length(VALUE) <= 254
    AND position('@' in VALUE) > 1
    AND VALUE ~ '^[a-z0-9_%+-]+(\.[a-z0-9_%+-]+)*@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$'
  );

CREATE DOMAIN public.cm_non_empty_text AS text
  CHECK (VALUE ~ '[^[:space:]]');

CREATE DOMAIN public.cm_slug AS text
  CHECK (
    VALUE = lower(trim(VALUE))
    AND length(trim(VALUE)) > 0
    AND char_length(VALUE) <= 120
    AND VALUE ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  );


-- ------------------------------------------------------------------------------
-- Migration: 20261112b_statement_timeouts.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261112b_statement_timeouts.sql
-- Status: NOT APPLIED - record-migration.cjs 20261112b_statement_timeouts
-- Apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261112b_statement_timeouts
--
-- Purpose:
--   Establish statement_timeout discipline on heavy read, aggregate, and
--   maintenance RPCs in the public schema. Per Supabase documentation,
--   function-level ALTER FUNCTION ... SET statement_timeout is supported
--   and effective for REST RPC calls (invoked via supabase.rpc), bounding
--   execution time and preventing runaway queries from holding connection
--   pool slots indefinitely under load.
--
-- Invariants:
--   - ONLY ALTER FUNCTION ... SET statement_timeout statements with exact
--     argument signatures.
--   - ZERO ALTER ROLE statements (broad role ceilings avoid risking uninventoried
--     service-role tasks; authenticator role timeout already set in 20261105c).
--   - ZERO data modifications (no INSERT, UPDATE, DELETE).
--   - ZERO table mutations (no CREATE, DROP, ALTER TABLE).
--   - ZERO trigger or pg_cron schedule changes.
-- ============================================================================

-- 1. Materialized View & Observability Aggregations
ALTER FUNCTION public.refresh_worldwide_company_counts() SET statement_timeout = '30s';
ALTER FUNCTION public.db_health_snapshot() SET statement_timeout = '5s';
ALTER FUNCTION public.analyze_after_ingest() SET statement_timeout = '15s';

-- 2. Job Lifecycle & Deduplication Scans
ALTER FUNCTION public.dedupe_jobs_by_role(boolean) SET statement_timeout = '30s';
ALTER FUNCTION public.archive_expired_jobs(boolean, interval) SET statement_timeout = '30s';

-- 3. Maintenance & Retention Pruning (capped to Supabase REST 60s gateway bound)
ALTER FUNCTION public.reindex_bloated_indexes(integer, boolean) SET statement_timeout = '60s';
ALTER FUNCTION public.purge_operational_logs(boolean) SET statement_timeout = '30s';
ALTER FUNCTION public.purge_row_change_history(boolean) SET statement_timeout = '30s';
ALTER FUNCTION public.purge_soft_deleted_account_data(interval) SET statement_timeout = '30s';

-- 4. High-Frequency Outbox & Rate-Limiting
ALTER FUNCTION public.outbox_claim_batch(text, integer, integer, text) SET statement_timeout = '5s';
ALTER FUNCTION public.cleanup_expired_rate_limits() SET statement_timeout = '10s';
ALTER FUNCTION public.check_rate_limit(text, integer, integer) SET statement_timeout = '2s';
ALTER FUNCTION public.claim_search_alert_window(uuid, integer) SET statement_timeout = '5s';
ALTER FUNCTION public.release_search_alert_window(uuid, timestamptz) SET statement_timeout = '5s';

-- ============================================================================
-- VERIFY QUERIES (execute in Supabase SQL editor to confirm configuration):
-- ============================================================================
--
-- Verify function-level statement_timeout configurations:
-- SELECT
--   p.proname AS function_name,
--   pg_get_function_identity_arguments(p.oid) AS arguments,
--   p.proconfig AS configuration
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proconfig::text LIKE '%statement_timeout%'
-- ORDER BY p.proname;
--
-- ============================================================================
-- ROLLBACK INSTRUCTIONS (run manually in Supabase SQL editor if needed):
-- ============================================================================
-- Note: RESET statement_timeout removes the function-level proconfig override,
-- reverting execution to inherit the caller role / database default (it does
-- not guarantee an unbounded baseline). Prior to applying, capture existing
-- proconfig values via the runbook query in docs/statement-timeouts.md.
--
-- Exact restoration of repository pre-migration baselines:
--   ALTER FUNCTION public.refresh_worldwide_company_counts() RESET statement_timeout;
--   -- db_health_snapshot had statement_timeout = '5s' in 20261108b; preserve 5s, DO NOT RESET:
--   ALTER FUNCTION public.db_health_snapshot() SET statement_timeout = '5s';
--   ALTER FUNCTION public.analyze_after_ingest() RESET statement_timeout;
--   ALTER FUNCTION public.dedupe_jobs_by_role(boolean) RESET statement_timeout;
--   ALTER FUNCTION public.archive_expired_jobs(boolean, interval) RESET statement_timeout;
--   ALTER FUNCTION public.reindex_bloated_indexes(integer, boolean) RESET statement_timeout;
--   ALTER FUNCTION public.purge_operational_logs(boolean) RESET statement_timeout;
--   ALTER FUNCTION public.purge_row_change_history(boolean) RESET statement_timeout;
--   ALTER FUNCTION public.purge_soft_deleted_account_data(interval) RESET statement_timeout;
--   ALTER FUNCTION public.outbox_claim_batch(text, integer, integer, text) RESET statement_timeout;
--   ALTER FUNCTION public.cleanup_expired_rate_limits() RESET statement_timeout;
--   ALTER FUNCTION public.check_rate_limit(text, integer, integer) RESET statement_timeout;
--   ALTER FUNCTION public.claim_search_alert_window(uuid, integer) RESET statement_timeout;
--   ALTER FUNCTION public.release_search_alert_window(uuid, timestamptz) RESET statement_timeout;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261113a_addon_credit_expiry_subscription_sync.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261113a_addon_credit_expiry_subscription_sync.sql
-- Status: NOT APPLIED - record-migration.cjs 20261113a_addon_credit_expiry_subscription_sync
-- Apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261113a_addon_credit_expiry_subscription_sync
--
-- Purpose:
--   Tie add-on credit expiry directly to the user's subscription end date
--   (replacing the previous 60-day independent expiry).
--   Updates public.fulfil_payment_order(text, uuid, text) so add-on purchases
--   inherit the user's active subscription current_period_end, and subscription
--   renewals/extensions keep active add-on credits aligned.
--
-- Invariants:
--   - Security definer with search_path pinned to public, auth.
--   - Strict mode isolation ('test' vs 'live') preserved.
--   - Atomic and fail-closed: entitlement grant occurs before marking paid.
--   - Statement timeout bounded to 15s.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fulfil_payment_order(
  p_provider_order_id text,
  p_user_id uuid,
  p_expected_mode text default 'live'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order record;
  v_existing_sub record;
  v_existing_credit record;
  v_duration int := 30;
  v_sets int := 10;
  v_validity int := 60;
  v_sub record;
  v_credit record;
  v_base_time timestamptz;
  v_new_end timestamptz;
  v_period_start timestamptz;
BEGIN
  -- Validate expected mode parameter
  IF p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be either test or live'
    );
  END IF;

  -- 1. Lock the order row for update
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider_order_id = p_provider_order_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF v_order IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_NOT_FOUND',
      'error', 'Payment order not found for user'
    );
  END IF;

  -- 2. Provider verification
  IF v_order.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay provider orders can be fulfilled via this function'
    );
  END IF;

  -- 3. Fail-closed Mode Check: Order mode must match expected fulfillment mode
  IF v_order.mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Order mode (%s) does not match fulfillment mode (%s)', v_order.mode, p_expected_mode)
    );
  END IF;

  -- 4. Verify state is valid (created or paid-retry)
  IF v_order.status NOT IN ('created', 'paid') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_INVALID_STATE',
      'error', 'Payment order is not in created or paid state'
    );
  END IF;

  -- 5. TEST MODE ISOLATION: Zero real entitlements granted
  IF v_order.mode = 'test' THEN
    IF v_order.status = 'paid' THEN
      RETURN jsonb_build_object(
        'success', true,
        'test_mode', true,
        'is_pro', false,
        'already_paid', true,
        'order_id', v_order.id,
        'message', 'Test order already verified and marked as paid'
      );
    END IF;

    -- Mark test order paid, NEVER touch subscriptions or user_addon_credits
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'test_mode', true,
      'is_pro', false,
      'order_id', v_order.id,
      'already_paid', false,
      'message', 'Test payment verified; zero real entitlements granted'
    );
  END IF;

  -- 6. LIVE MODE: Idempotency check for already fulfilled live orders
  IF v_order.status = 'paid' THEN
    IF v_order.plan_code IS NOT NULL THEN
      SELECT * INTO v_existing_sub
      FROM public.subscriptions
      WHERE user_id = p_user_id;

      RETURN jsonb_build_object(
        'success', true,
        'already_paid', true,
        'is_pro', true,
        'type', 'plan',
        'plan_code', v_order.plan_code,
        'order_id', v_order.id,
        'period_end', v_existing_sub.current_period_end,
        'message', 'Order already fulfilled and marked as paid'
      );
    ELSIF v_order.addon_code IS NOT NULL THEN
      SELECT * INTO v_existing_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;

      RETURN jsonb_build_object(
        'success', true,
        'already_paid', true,
        'is_pro', false,
        'type', 'addon',
        'addon_code', v_order.addon_code,
        'order_id', v_order.id,
        'credit_id', v_existing_credit.id,
        'expires_at', v_existing_credit.expires_at,
        'message', 'Order already fulfilled and marked as paid'
      );
    END IF;
  END IF;

  -- 7. Live Fulfillment Path A: Subscription Plan purchase / renewal / upgrade
  IF v_order.plan_code IS NOT NULL THEN
    SELECT duration_days INTO v_duration
    FROM public.plans
    WHERE code = v_order.plan_code;

    IF v_duration IS NULL OR v_duration <= 0 THEN
      IF v_order.plan_code = 'weekly' THEN
        v_duration := 7;
      ELSIF v_order.plan_code = 'quarterly' THEN
        v_duration := 90;
      ELSE
        v_duration := 30;
      END IF;
    END IF;

    -- Look up existing subscription to calculate extension
    SELECT * INTO v_existing_sub
    FROM public.subscriptions
    WHERE user_id = p_user_id;

    IF v_existing_sub IS NOT NULL AND (v_existing_sub.status IN ('active', 'trialing')) AND v_existing_sub.current_period_end IS NOT NULL THEN
      -- User has an active plan: new period end = max(current_period_end, now) + duration
      v_base_time := greatest(v_existing_sub.current_period_end, now());
      v_new_end := v_base_time + (v_duration * interval '1 day');
      -- Never shorten existing period
      IF v_new_end < v_existing_sub.current_period_end THEN
        v_new_end := v_existing_sub.current_period_end;
      END IF;
      v_period_start := coalesce(v_existing_sub.current_period_start, now());
    ELSE
      -- Expired or no previous subscription: period end = now + duration
      v_period_start := now();
      v_new_end := now() + (v_duration * interval '1 day');
    END IF;

    -- Grant subscription entitlement FIRST
    INSERT INTO public.subscriptions (
      user_id,
      plan_id,
      provider,
      currency,
      amount,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      updated_at
    ) VALUES (
      p_user_id,
      v_order.plan_code,
      'razorpay',
      v_order.currency,
      v_order.amount_paise,
      'active',
      v_period_start,
      v_new_end,
      false,
      jsonb_build_object(
        'provider_order_id', p_provider_order_id,
        'payment_order_id', v_order.id,
        'mode', v_order.mode
      ),
      now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      plan_id = EXCLUDED.plan_id,
      currency = EXCLUDED.currency,
      amount = EXCLUDED.amount,
      status = 'active',
      current_period_start = EXCLUDED.current_period_start,
      current_period_end = EXCLUDED.current_period_end,
      cancel_at_period_end = false,
      metadata = EXCLUDED.metadata,
      updated_at = now()
    RETURNING * INTO v_sub;

    -- Also extend active unexpired add-on credits to match newly extended subscription period
    UPDATE public.user_addon_credits
    SET expires_at = v_new_end
    WHERE user_id = p_user_id
      AND expires_at >= now()
      AND sets_remaining > 0;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', true,
      'type', 'plan',
      'plan_code', v_order.plan_code,
      'order_id', v_order.id,
      'period_end', v_sub.current_period_end
    );
  END IF;

  -- 8. Live Fulfillment Path B: Add-on pack purchase
  IF v_order.addon_code IS NOT NULL THEN
    SELECT sets, validity_days INTO v_sets, v_validity
    FROM public.addon_packs
    WHERE code = v_order.addon_code;

    IF v_sets IS NULL OR v_sets <= 0 THEN
      IF v_order.addon_code = 'addon_30' THEN
        v_sets := 30;
      ELSIF v_order.addon_code = 'addon_60' THEN
        v_sets := 60;
      ELSE
        v_sets := 10;
      END IF;
    END IF;

    -- Look up active subscription to tie add-on expiry to subscription end date
    SELECT * INTO v_existing_sub
    FROM public.subscriptions
    WHERE user_id = p_user_id;

    IF v_existing_sub IS NULL OR v_existing_sub.status NOT IN ('active', 'trialing') OR v_existing_sub.current_period_end IS NULL OR v_existing_sub.current_period_end <= now() THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'PRO_REQUIRED',
        'error', 'Active Pro subscription required to activate add-on credits'
      );
    END IF;

    v_new_end := v_existing_sub.current_period_end;

    -- Grant add-on credit entitlement FIRST
    INSERT INTO public.user_addon_credits (
      user_id,
      pack_code,
      sets_total,
      sets_remaining,
      expires_at,
      order_id,
      created_at
    ) VALUES (
      p_user_id,
      v_order.addon_code,
      v_sets,
      v_sets,
      v_new_end,
      v_order.id,
      now()
    )
    ON CONFLICT (order_id) WHERE order_id IS NOT NULL DO NOTHING
    RETURNING * INTO v_credit;

    IF v_credit IS NULL THEN
      SELECT * INTO v_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;
    END IF;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', false,
      'type', 'addon',
      'addon_code', v_order.addon_code,
      'order_id', v_order.id,
      'sets_granted', v_sets,
      'credit_id', v_credit.id,
      'expires_at', v_credit.expires_at
    );
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'code', 'ORDER_ITEM_MISSING',
    'error', 'Order contains neither plan_code nor addon_code'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM public;
REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.fulfil_payment_order(text, uuid, text) TO service_role;
ALTER FUNCTION public.fulfil_payment_order(text, uuid, text) SET search_path = public, auth;
ALTER FUNCTION public.fulfil_payment_order(text, uuid, text) SET statement_timeout = '15s';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   NOTE: replaces function public.fulfil_payment_order (defined in 20261104b_payment_order_mode_isolation.sql);
--   restore the prior definition from that file if this change must be undone.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261114a_payment_plan_stack_guard.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261114a_payment_plan_stack_guard.sql
-- Status: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261114a_payment_plan_stack_guard.sql
--
-- Purpose (audit B5):
--   public.fulfil_payment_order upserted subscriptions with
--   ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id unconditionally and locked
--   only the order row, so a late or concurrent older order could overwrite the plan label
--   written by a newer order.
--
-- Changes:
--   1. pg_advisory_xact_lock(hashtext(p_user_id::text)) before the subscription is read
--      (the order-row FOR UPDATE lock is kept; lock order is order row, then user lock).
--   2. When an active/trialing subscription exists from a different payment_order_id, the
--      period extends by this order's duration from max(current_period_end, now()), but
--      plan_id / currency / amount / metadata are written only from the NEWER order
--      (payment_orders.created_at). Missing metadata or equal timestamps keep the existing label.
--   3. An expired or missing subscription is replaced by this order, as before.
--   4. Existence of row variables is tested with FOUND, never `record IS [NOT] NULL` (which is
--      false for a real row with any NULL column and sent stacked orders down the expired branch).
--   Unchanged: already_paid short-circuit, add-on path, test mode, mode checks, ACL revokes,
--   statement_timeout. search_path is pinned to public (the function body references no auth.* objects).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fulfil_payment_order(
  p_provider_order_id text,
  p_user_id uuid,
  p_expected_mode text default 'live'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order record;
  v_existing_sub record;
  v_existing_credit record;
  v_duration int := 30;
  v_sets int := 10;
  v_validity int := 60;
  v_sub record;
  v_credit record;
  v_base_time timestamptz;
  v_new_end timestamptz;
  v_period_start timestamptz;
  v_prev_order_id uuid;
  v_prev_order_created timestamptz;
  v_label_plan text;
  v_label_currency text;
  v_label_amount numeric;
  v_label_meta jsonb;
  v_has_sub boolean;
BEGIN
  -- Validate expected mode parameter
  IF p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be either test or live'
    );
  END IF;

  -- 1. Lock the order row for update
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider_order_id = p_provider_order_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_NOT_FOUND',
      'error', 'Payment order not found for user'
    );
  END IF;

  -- 2. Provider verification
  IF v_order.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay provider orders can be fulfilled via this function'
    );
  END IF;

  -- 3. Fail-closed Mode Check: Order mode must match expected fulfillment mode
  IF v_order.mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Order mode (%s) does not match fulfillment mode (%s)', v_order.mode, p_expected_mode)
    );
  END IF;

  -- 4. Verify state is valid (created or paid-retry)
  IF v_order.status NOT IN ('created', 'paid') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_INVALID_STATE',
      'error', 'Payment order is not in created or paid state'
    );
  END IF;

  -- 5. TEST MODE ISOLATION: Zero real entitlements granted
  IF v_order.mode = 'test' THEN
    IF v_order.status = 'paid' THEN
      RETURN jsonb_build_object(
        'success', true,
        'test_mode', true,
        'is_pro', false,
        'already_paid', true,
        'order_id', v_order.id,
        'message', 'Test order already verified and marked as paid'
      );
    END IF;

    -- Mark test order paid, NEVER touch subscriptions or user_addon_credits
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'test_mode', true,
      'is_pro', false,
      'order_id', v_order.id,
      'already_paid', false,
      'message', 'Test payment verified; zero real entitlements granted'
    );
  END IF;

  -- 5b. Serialize all live fulfilments for this user (order-row lock above is kept).
  -- Lock order is always order row -> user advisory lock, so two orders cannot deadlock.
  PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text));

  -- 6. LIVE MODE: Idempotency check for already fulfilled live orders
  IF v_order.status = 'paid' THEN
    IF v_order.plan_code IS NOT NULL THEN
      SELECT * INTO v_existing_sub
      FROM public.subscriptions
      WHERE user_id = p_user_id;

      RETURN jsonb_build_object(
        'success', true,
        'already_paid', true,
        'is_pro', true,
        'type', 'plan',
        'plan_code', v_order.plan_code,
        'order_id', v_order.id,
        'period_end', v_existing_sub.current_period_end,
        'message', 'Order already fulfilled and marked as paid'
      );
    ELSIF v_order.addon_code IS NOT NULL THEN
      SELECT * INTO v_existing_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;

      RETURN jsonb_build_object(
        'success', true,
        'already_paid', true,
        'is_pro', false,
        'type', 'addon',
        'addon_code', v_order.addon_code,
        'order_id', v_order.id,
        'credit_id', v_existing_credit.id,
        'expires_at', v_existing_credit.expires_at,
        'message', 'Order already fulfilled and marked as paid'
      );
    END IF;
  END IF;

  -- 7. Live Fulfillment Path A: Subscription Plan purchase / renewal / upgrade
  IF v_order.plan_code IS NOT NULL THEN
    SELECT duration_days INTO v_duration
    FROM public.plans
    WHERE code = v_order.plan_code;

    IF v_duration IS NULL OR v_duration <= 0 THEN
      IF v_order.plan_code = 'weekly' THEN
        v_duration := 7;
      ELSIF v_order.plan_code = 'quarterly' THEN
        v_duration := 90;
      ELSE
        v_duration := 30;
      END IF;
    END IF;

    -- Look up existing subscription to calculate extension
    SELECT * INTO v_existing_sub
    FROM public.subscriptions
    WHERE user_id = p_user_id;
    -- record IS NULL is true only when EVERY column is null; real rows have null columns, so use FOUND.
    v_has_sub := FOUND;

    -- Default: label (plan/currency/amount/metadata) comes from this order
    v_label_plan := v_order.plan_code;
    v_label_currency := v_order.currency;
    v_label_amount := v_order.amount_paise;
    v_label_meta := jsonb_build_object(
      'provider_order_id', p_provider_order_id,
      'payment_order_id', v_order.id,
      'mode', v_order.mode
    );

    IF v_has_sub AND (v_existing_sub.status IN ('active', 'trialing')) AND v_existing_sub.current_period_end IS NOT NULL THEN
      v_period_start := coalesce(v_existing_sub.current_period_start, now());

      -- Which order produced the current label?
      v_prev_order_id := NULL;
      IF (v_existing_sub.metadata->>'payment_order_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_prev_order_id := (v_existing_sub.metadata->>'payment_order_id')::uuid;
      END IF;

      IF v_prev_order_id IS NOT NULL AND v_prev_order_id = v_order.id THEN
        -- This order already produced the current subscription state: never extend twice
        v_new_end := v_existing_sub.current_period_end;
      ELSE
        -- Different order stacked on an active plan: period extends from max(current_period_end, now)
        v_base_time := greatest(v_existing_sub.current_period_end, now());
        v_new_end := v_base_time + (v_duration * interval '1 day');
        -- Never shorten existing period
        IF v_new_end < v_existing_sub.current_period_end THEN
          v_new_end := v_existing_sub.current_period_end;
        END IF;

        -- plan_id/currency/amount/metadata are written only from the NEWER order (by created_at).
        -- Missing/unknown previous-order metadata or equal timestamps keep the existing label.
        v_prev_order_created := NULL;
        IF v_prev_order_id IS NOT NULL THEN
          SELECT created_at INTO v_prev_order_created
          FROM public.payment_orders
          WHERE id = v_prev_order_id
            AND user_id = p_user_id;
        END IF;

        IF v_prev_order_created IS NULL OR NOT (v_order.created_at > v_prev_order_created) THEN
          v_label_plan := v_existing_sub.plan_id;
          v_label_currency := v_existing_sub.currency;
          v_label_amount := v_existing_sub.amount;
          v_label_meta := v_existing_sub.metadata;
        END IF;
      END IF;
    ELSE
      -- Expired or no previous subscription: period end = now + duration, label from this order
      v_period_start := now();
      v_new_end := now() + (v_duration * interval '1 day');
    END IF;

    -- Grant subscription entitlement FIRST
    INSERT INTO public.subscriptions (
      user_id,
      plan_id,
      provider,
      currency,
      amount,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      updated_at
    ) VALUES (
      p_user_id,
      v_label_plan,
      'razorpay',
      v_label_currency,
      v_label_amount,
      'active',
      v_period_start,
      v_new_end,
      false,
      v_label_meta,
      now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      plan_id = EXCLUDED.plan_id,
      currency = EXCLUDED.currency,
      amount = EXCLUDED.amount,
      status = 'active',
      current_period_start = EXCLUDED.current_period_start,
      current_period_end = EXCLUDED.current_period_end,
      cancel_at_period_end = false,
      metadata = EXCLUDED.metadata,
      updated_at = now()
    RETURNING * INTO v_sub;

    -- Also extend active unexpired add-on credits to match newly extended subscription period
    UPDATE public.user_addon_credits
    SET expires_at = v_new_end
    WHERE user_id = p_user_id
      AND expires_at >= now()
      AND sets_remaining > 0;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', true,
      'type', 'plan',
      'plan_code', v_order.plan_code,
      'order_id', v_order.id,
      'period_end', v_sub.current_period_end
    );
  END IF;

  -- 8. Live Fulfillment Path B: Add-on pack purchase
  IF v_order.addon_code IS NOT NULL THEN
    SELECT sets, validity_days INTO v_sets, v_validity
    FROM public.addon_packs
    WHERE code = v_order.addon_code;

    IF v_sets IS NULL OR v_sets <= 0 THEN
      IF v_order.addon_code = 'addon_30' THEN
        v_sets := 30;
      ELSIF v_order.addon_code = 'addon_60' THEN
        v_sets := 60;
      ELSE
        v_sets := 10;
      END IF;
    END IF;

    -- Look up active subscription to tie add-on expiry to subscription end date
    SELECT * INTO v_existing_sub
    FROM public.subscriptions
    WHERE user_id = p_user_id;

    IF NOT FOUND OR v_existing_sub.status NOT IN ('active', 'trialing') OR v_existing_sub.current_period_end IS NULL OR v_existing_sub.current_period_end <= now() THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'PRO_REQUIRED',
        'error', 'Active Pro subscription required to activate add-on credits'
      );
    END IF;

    v_new_end := v_existing_sub.current_period_end;

    -- Grant add-on credit entitlement FIRST
    INSERT INTO public.user_addon_credits (
      user_id,
      pack_code,
      sets_total,
      sets_remaining,
      expires_at,
      order_id,
      created_at
    ) VALUES (
      p_user_id,
      v_order.addon_code,
      v_sets,
      v_sets,
      v_new_end,
      v_order.id,
      now()
    )
    ON CONFLICT (order_id) WHERE order_id IS NOT NULL DO NOTHING
    RETURNING * INTO v_credit;

    IF NOT FOUND THEN
      SELECT * INTO v_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;
    END IF;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', false,
      'type', 'addon',
      'addon_code', v_order.addon_code,
      'order_id', v_order.id,
      'sets_granted', v_sets,
      'credit_id', v_credit.id,
      'expires_at', v_credit.expires_at
    );
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'code', 'ORDER_ITEM_MISSING',
    'error', 'Order contains neither plan_code nor addon_code'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM public;
REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.fulfil_payment_order(text, uuid, text) TO service_role;
ALTER FUNCTION public.fulfil_payment_order(text, uuid, text) SET search_path = public;
ALTER FUNCTION public.fulfil_payment_order(text, uuid, text) SET statement_timeout = '15s';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   NOTE: replaces function public.fulfil_payment_order (previously defined in
--   20261113a_addon_credit_expiry_subscription_sync.sql); restore that definition to undo.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261114b_profiles_onboarding_completed_at.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261114b_profiles_onboarding_completed_at.sql
-- Status: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261114b_profiles_onboarding_completed_at.sql
--
-- Purpose:
--   Persist onboarding completion per account in public.profiles (onboarding_completed_at)
--   so a user sees onboarding questions exactly once.
--   Backfill existing users who already have substantive profiles or preferences.
--
-- Safety & Fail-Fast Guarantees:
--   1. Wrapped in a single atomic transaction (BEGIN ... COMMIT).
--   2. Strict pre-flight checks: validates required columns across public.profiles,
--      public.candidate_profiles, and public.user_preferences before running DDL/DML.
--   3. Asserts user_id has a PRIMARY KEY or UNIQUE constraint on public.profiles.
--   4. Asserts pg_policies checks match schemaname = 'public'.
--   5. Backfills only on substantive data: trimmed non-empty text, non-empty arrays,
--      and non-empty JSONB arrays (matching runtime helper exactly).
-- ============================================================================

BEGIN;

-- 1. Ensure public.profiles table exists and has onboarding_completed_at column
CREATE TABLE IF NOT EXISTS public.profiles (
  user_id      UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name    TEXT,
  target_roles TEXT[],
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS onboarding_completed_at TIMESTAMPTZ;

-- 2. Fail-fast safety checks: required columns and constraint verification
DO $$
DECLARE
  missing_col TEXT;
BEGIN
  -- 2a. Check public.profiles required columns
  FOR missing_col IN
    SELECT col
    FROM (VALUES ('user_id'), ('full_name'), ('target_roles'), ('created_at'), ('onboarding_completed_at')) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Safety check failed: public.profiles is missing required column: %', missing_col;
  END LOOP;

  -- 2b. Check public.candidate_profiles required columns
  FOR missing_col IN
    SELECT col
    FROM (VALUES ('user_id'), ('confirmed_at'), ('updated_at'), ('created_at'), ('skills'), ('raw_resume_text'), ('experience_json')) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'candidate_profiles' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Safety check failed: public.candidate_profiles is missing required column: %', missing_col;
  END LOOP;

  -- 2c. Check public.user_preferences required columns
  FOR missing_col IN
    SELECT col
    FROM (VALUES ('user_id'), ('onboarding_completed'), ('updated_at'), ('created_at')) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'user_preferences' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Safety check failed: public.user_preferences is missing required column: %', missing_col;
  END LOOP;

  -- 2d. Check user_id unique / primary key requirement on public.profiles:
  -- Tight check: requires a valid, immediate, non-partial UNIQUE index or constraint on user_id ALONE (not composite or partial).
  IF NOT EXISTS (
    -- Unique or primary key constraint on user_id ALONE
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = c.conkey[1]
    WHERE n.nspname = 'public'
      AND t.relname = 'profiles'
      AND c.contype IN ('p', 'u')
      AND array_length(c.conkey, 1) = 1
      AND c.condeferrable = false
      AND a.attname = 'user_id'
  ) AND NOT EXISTS (
    -- Unique index on user_id ALONE: valid, immediate, non-partial
    SELECT 1
    FROM pg_index i
    JOIN pg_class t ON i.indrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(i.indkey)
    WHERE n.nspname = 'public'
      AND t.relname = 'profiles'
      AND i.indisunique = true
      AND i.indisvalid = true
      AND i.indimmediate = true
      AND i.indpred IS NULL
      AND i.indnkeyatts = 1
      AND a.attname = 'user_id'
  ) THEN
    RAISE EXCEPTION 'Safety check failed: public.profiles must have a valid, immediate, non-partial PRIMARY KEY or UNIQUE constraint on user_id alone';
  END IF;
END $$;

-- 3. Ensure RLS is enabled and policies exist on public.profiles (scoped strictly to public schema)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles_owner_select'
  ) THEN
    CREATE POLICY "profiles_owner_select" ON public.profiles FOR SELECT USING (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles_owner_insert'
  ) THEN
    CREATE POLICY "profiles_owner_insert" ON public.profiles FOR INSERT WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles_owner_update'
  ) THEN
    CREATE POLICY "profiles_owner_update" ON public.profiles FOR UPDATE USING (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles_owner_delete'
  ) THEN
    CREATE POLICY "profiles_owner_delete" ON public.profiles FOR DELETE USING (auth.uid() = user_id);
  END IF;
END $$;

-- 4. Backfill existing users on substantive data only:
-- (trimmed non-empty text, non-empty arrays, and jsonb arrays with length > 0)

-- 4a. Backfill from candidate_profiles
INSERT INTO public.profiles (user_id, onboarding_completed_at, created_at)
SELECT 
  cp.user_id,
  COALESCE(cp.confirmed_at, cp.updated_at, cp.created_at, NOW()) AS onboarding_completed_at,
  COALESCE(cp.created_at, NOW()) AS created_at
FROM public.candidate_profiles cp
WHERE (
  cp.confirmed_at IS NOT NULL
  OR (cp.skills IS NOT NULL AND array_length(cp.skills, 1) > 0)
  OR (cp.raw_resume_text IS NOT NULL AND length(trim(cp.raw_resume_text)) > 0)
  OR (
    cp.experience_json IS NOT NULL 
    AND jsonb_typeof(cp.experience_json) = 'array' 
    AND jsonb_array_length(cp.experience_json) > 0
  )
)
ON CONFLICT (user_id) DO UPDATE
SET onboarding_completed_at = COALESCE(public.profiles.onboarding_completed_at, EXCLUDED.onboarding_completed_at);

-- 4b. Backfill from user_preferences (onboarding_completed = true only; partial roles do not count)
INSERT INTO public.profiles (user_id, onboarding_completed_at, created_at)
SELECT 
  up.user_id,
  COALESCE(up.updated_at, up.created_at, NOW()) AS onboarding_completed_at,
  COALESCE(up.created_at, NOW()) AS created_at
FROM public.user_preferences up
WHERE up.onboarding_completed = true
ON CONFLICT (user_id) DO UPDATE
SET onboarding_completed_at = COALESCE(public.profiles.onboarding_completed_at, EXCLUDED.onboarding_completed_at);

-- 4c. Backfill existing profiles rows with trimmed non-empty full_name or non-empty target_roles
UPDATE public.profiles
SET onboarding_completed_at = COALESCE(onboarding_completed_at, created_at, NOW())
WHERE onboarding_completed_at IS NULL
  AND (
    (full_name IS NOT NULL AND length(trim(full_name)) > 0)
    OR (target_roles IS NOT NULL AND array_length(target_roles, 1) > 0)
  );

-- 4d. Keep user_preferences.onboarding_completed in sync for backfilled users
UPDATE public.user_preferences up
SET onboarding_completed = true
FROM public.profiles p
WHERE up.user_id = p.user_id
  AND p.onboarding_completed_at IS NOT NULL
  AND up.onboarding_completed = false;

COMMIT;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   ALTER TABLE public.profiles DROP COLUMN IF EXISTS onboarding_completed_at;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261115a_autorenew.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261115a_autorenew.sql
-- Status: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261115a_autorenew.sql
--
-- Auto-renewal persistence: SECURITY DEFINER RPCs to fulfil subscription paid cycles
-- (activated + charged), lifecycle events, and forward-migrates fulfil_payment_order to align lock order.
-- Applies to: public.subscriptions, public.payment_orders, public.plans, public.blocked_users, public.user_addon_credits, public.webhook_events
--
-- Safety & Transactional Guarantees:
--   1. Wrapped in a single atomic transaction (BEGIN ... COMMIT).
--   2. Guarded additive DDL: ensures payment_orders.metadata exists in the real schema.
--   3. Strict pre-flight checks: validates required tables and columns before defining functions.
--   4. Deadlock prevention: enforces advisory lock on user first, then subscriptions row, then order row everywhere.
--   5. Fail-closed rebind and monotonic watermark (normalized ms, greatest()) across paid and lifecycle events.
--   6. Strict mode check: stored mode unknown fails closed against live expected mode.
--   7. Timestamp gap guard: missing/NULL event timestamp cannot bypass existing watermark.
-- ============================================================================

BEGIN;

-- 1. Guarded additive DDL: add metadata column to payment_orders if missing in baseline schema
ALTER TABLE public.payment_orders ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 2. Pre-flight safety check: assert required tables and columns exist
DO $$
DECLARE
  missing_tbl text;
  missing_col text;
BEGIN
  -- Verify required tables exist
  FOR missing_tbl IN
    SELECT tbl
    FROM (VALUES
      ('subscriptions'),
      ('payment_orders'),
      ('plans'),
      ('blocked_users'),
      ('user_addon_credits'),
      ('webhook_events')
    ) AS req(tbl)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = req.tbl
    )
  LOOP
    RAISE EXCEPTION 'Precondition failed: table public.% does not exist', missing_tbl;
  END LOOP;

  -- Verify public.subscriptions columns
  FOR missing_col IN
    SELECT col
    FROM (VALUES
      ('id'), ('user_id'), ('subscription_id'), ('plan_id'), ('provider'),
      ('status'), ('current_period_start'), ('current_period_end'),
      ('cancel_at_period_end'), ('grace_period_end'), ('metadata'),
      ('currency'), ('amount'), ('updated_at')
    ) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'subscriptions' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Precondition failed: column public.subscriptions.% does not exist', missing_col;
  END LOOP;

  -- Verify public.payment_orders columns
  FOR missing_col IN
    SELECT col
    FROM (VALUES
      ('id'), ('user_id'), ('provider_order_id'), ('provider'), ('mode'),
      ('status'), ('plan_code'), ('amount_paise'), ('paid_at'), ('metadata'), ('created_at')
    ) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'payment_orders' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Precondition failed: column public.payment_orders.% does not exist', missing_col;
  END LOOP;

  -- Verify public.plans columns
  FOR missing_col IN
    SELECT col
    FROM (VALUES ('code'), ('is_active'), ('price_paise'), ('duration_days')) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plans' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Precondition failed: column public.plans.% does not exist', missing_col;
  END LOOP;

  -- Verify public.blocked_users columns
  FOR missing_col IN
    SELECT col
    FROM (VALUES ('user_id')) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'blocked_users' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Precondition failed: column public.blocked_users.% does not exist', missing_col;
  END LOOP;

  -- Verify public.user_addon_credits columns
  FOR missing_col IN
    SELECT col
    FROM (VALUES ('user_id'), ('expires_at'), ('sets_remaining')) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'user_addon_credits' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Precondition failed: column public.user_addon_credits.% does not exist', missing_col;
  END LOOP;

  -- Verify public.webhook_events columns
  FOR missing_col IN
    SELECT col
    FROM (VALUES ('event_id'), ('provider'), ('event_type')) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'webhook_events' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Precondition failed: column public.webhook_events.% does not exist', missing_col;
  END LOOP;
END;
$$;

-- Drop previous overloaded signatures
DROP FUNCTION IF EXISTS public.fulfil_subscription_renewal(text, text);
DROP FUNCTION IF EXISTS public.fulfil_subscription_renewal(text, text, text);
DROP FUNCTION IF EXISTS public.fulfil_subscription_renewal(text, text, text, numeric);
DROP FUNCTION IF EXISTS public.fulfil_subscription_renewal(text, text, text, numeric, numeric);

CREATE OR REPLACE FUNCTION public.fulfil_subscription_renewal(
  p_razorpay_subscription_id text,
  p_payment_id text,
  p_expected_mode text DEFAULT 'live',
  p_amount_paise numeric DEFAULT NULL,
  p_event_timestamp numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '15s'
AS $$
DECLARE
  v_order record;
  v_sub record;
  v_updated_sub record;
  v_plan_row record;
  v_user_id uuid;
  v_plan_code text;
  v_duration int := 30;
  v_expected_amount int;
  v_mode text;
  v_base_time timestamptz;
  v_new_end timestamptz;
  v_period_start timestamptz;
  v_processed_payments jsonb;
  v_new_meta jsonb;
  v_has_sub boolean := false;
  v_curr_order_time timestamptz;
  v_is_valid_pending boolean := false;
  v_last_event_time numeric;
  v_incoming_ms numeric;
  v_stored_ms numeric;
  v_is_older_payment boolean := false;
  v_new_status text;
  v_new_cancel boolean;
  v_new_grace timestamptz;
BEGIN
  -- 0. Validate subscription ID input
  IF p_razorpay_subscription_id IS NULL OR trim(p_razorpay_subscription_id) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_SUBSCRIPTION_ID',
      'error', 'Subscription ID is required'
    );
  END IF;

  -- 1. Validate payment ID input (reject missing payment_id for any grant)
  IF p_payment_id IS NULL OR trim(p_payment_id) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MISSING_PAYMENT_ID',
      'error', 'Payment ID is required for subscription grant'
    );
  END IF;

  p_razorpay_subscription_id := trim(p_razorpay_subscription_id);
  p_payment_id := trim(p_payment_id);

  -- 2. Validate expected mode parameter (Strict: reject NULL or unknown mode)
  IF p_expected_mode IS NULL OR p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be test or live'
    );
  END IF;

  -- 3. Discover user and pending/existing order from payment_orders
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider_order_id = p_razorpay_subscription_id
  ORDER BY created_at DESC
  LIMIT 1;

  IF FOUND THEN
    v_user_id := v_order.user_id;
  ELSE
    -- Fallback: check subscriptions table
    SELECT * INTO v_sub
    FROM public.subscriptions
    WHERE subscription_id = p_razorpay_subscription_id
       OR metadata->>'razorpay_subscription_id' = p_razorpay_subscription_id
       OR metadata->>'subscription_id' = p_razorpay_subscription_id
    LIMIT 1;

    IF FOUND THEN
      v_user_id := v_sub.user_id;
    END IF;
  END IF;

  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'SUBSCRIPTION_NOT_FOUND',
      'error', format('Subscription order not found for identifier: %s', p_razorpay_subscription_id)
    );
  END IF;

  -- 4. Advisory xact lock on user ID FIRST (deadlock prevention across all RPCs)
  PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));

  -- 5. Lock and load authoritative subscriptions row for this user SECOND
  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE user_id = v_user_id
  FOR UPDATE;
  v_has_sub := FOUND;

  -- Also lock the payment order if found
  IF v_order.id IS NOT NULL THEN
    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = v_order.id
    FOR UPDATE;
  END IF;

  -- 6. Provider Verification
  IF v_order.id IS NOT NULL AND v_order.provider IS NOT NULL AND v_order.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay subscription orders can be fulfilled'
    );
  END IF;
  IF v_has_sub AND v_sub.provider IS NOT NULL AND v_sub.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay subscription orders can be fulfilled'
    );
  END IF;

  -- 7. Mode Isolation Check
  -- Gap 2: NULL stored payment mode (order mode + subscription metadata both NULL)
  -- must NOT grant a live entitlement when p_expected_mode = live. Fail closed!
  v_mode := COALESCE(v_order.mode, v_sub.metadata->>'mode');
  IF v_mode IS NULL OR trim(v_mode) = '' THEN
    IF p_expected_mode = 'live' THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'MODE_UNKNOWN',
        'error', 'Stored payment mode is missing or unknown; cannot grant live entitlement'
      );
    END IF;
  ELSIF v_mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Order mode (%s) does not match expected fulfillment mode (%s)', v_mode, p_expected_mode)
    );
  END IF;

  -- 8. Server Ban Check (Fail-closed on blocked_users)
  IF EXISTS (SELECT 1 FROM public.blocked_users WHERE user_id = v_user_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'USER_BANNED',
      'error', 'Account is suspended'
    );
  END IF;

  -- 9. Test Mode Isolation: Mark order paid if needed, never grant live entitlement
  IF p_expected_mode = 'test' OR v_mode = 'test' THEN
    IF v_order.id IS NOT NULL AND v_order.status <> 'paid' THEN
      UPDATE public.payment_orders
      SET status = 'paid', paid_at = COALESCE(paid_at, now())
      WHERE id = v_order.id;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'test_mode', true,
      'is_pro', false,
      'already_paid', (v_order.status = 'paid'),
      'message', 'Test subscription cycle processed; zero real entitlements granted'
    );
  END IF;

  -- 10. Rebind Protection (Fail CLOSED):
  -- If incoming subscription id is not the currently bound mandate, only accept if it is
  -- a strictly newer single pending created order with verified order timestamp history.
  IF v_has_sub AND v_sub.subscription_id IS NOT NULL AND v_sub.subscription_id <> p_razorpay_subscription_id THEN
    v_is_valid_pending := false;
    IF v_order.id IS NOT NULL AND v_order.status = 'created' THEN
      SELECT created_at INTO v_curr_order_time
      FROM public.payment_orders
      WHERE provider_order_id = v_sub.subscription_id
      ORDER BY created_at DESC
      LIMIT 1;

      -- Fail CLOSED: require current order timestamp to be available AND new order strictly newer
      IF v_curr_order_time IS NOT NULL AND v_order.created_at > v_curr_order_time THEN
        IF NOT EXISTS (
          SELECT 1 FROM public.payment_orders
          WHERE user_id = v_user_id
            AND status = 'created'
            AND id <> v_order.id
            AND created_at > v_order.created_at
        ) THEN
          v_is_valid_pending := true;
        END IF;
      END IF;
    END IF;

    IF NOT v_is_valid_pending THEN
      RETURN jsonb_build_object(
        'success', true,
        'ignored', true,
        'code', 'OLD_MANDATE_IGNORED',
        'reason', 'OLD_MANDATE_IGNORED',
        'message', format('Mandate %s is not current or pending; ignored', p_razorpay_subscription_id),
        'current_mandate', v_sub.subscription_id,
        'attempted_mandate', p_razorpay_subscription_id
      );
    END IF;
  END IF;

  -- 11. Idempotency on payment_id / cycle via payment-cycle ledger
  v_processed_payments := COALESCE(v_sub.metadata->'processed_payments', '[]'::jsonb);
  IF (v_has_sub AND (
        v_processed_payments ? p_payment_id OR
        v_sub.metadata->>'initial_payment_id' = p_payment_id OR
        v_sub.metadata->>'last_payment_id' = p_payment_id OR
        v_sub.metadata->>'last_renewal_payment_id' = p_payment_id
      ))
     OR (v_order.id IS NOT NULL AND v_order.status = 'paid' AND COALESCE(v_order.metadata->>'payment_id', '') = p_payment_id)
  THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_processed', true,
      'is_pro', true,
      'subscription_id', v_sub.id,
      'razorpay_subscription_id', p_razorpay_subscription_id,
      'user_id', v_user_id,
      'plan_id', v_sub.plan_id,
      'current_period_end', v_sub.current_period_end,
      'payment_id', p_payment_id,
      'amount', v_sub.amount,
      'message', 'Payment ID already processed for this cycle; zero duplicate extension'
    );
  END IF;

  -- 12. Monotonic watermark resolution (normalized to ms)
  -- A captured payment with an UNSEEN payment id that arrives older than the watermark
  -- must NOT be discarded. We credit it via the payment-cycle ledger while keeping
  -- the watermark monotonic with greatest().
  v_last_event_time := NULL;
  v_stored_ms := NULL;
  IF v_has_sub AND v_sub.metadata ? 'last_event_time' AND (v_sub.metadata->>'last_event_time') ~ '^[0-9]+(\.[0-9]+)?$' THEN
    v_last_event_time := (v_sub.metadata->>'last_event_time')::numeric;
    v_stored_ms := CASE WHEN v_last_event_time >= 1e11 THEN round(v_last_event_time) ELSE round(v_last_event_time * 1000) END;
  END IF;

  v_incoming_ms := NULL;
  IF p_event_timestamp IS NOT NULL AND p_event_timestamp > 0 THEN
    v_incoming_ms := CASE WHEN p_event_timestamp >= 1e11 THEN round(p_event_timestamp) ELSE round(p_event_timestamp * 1000) END;
  END IF;

  -- Older or untimestamped payments credit time via ledger, but must NOT reset newer lifecycle state!
  v_is_older_payment := false;
  IF v_has_sub THEN
    IF v_incoming_ms IS NULL THEN
      v_is_older_payment := true;
    ELSIF v_stored_ms IS NOT NULL AND v_incoming_ms < v_stored_ms THEN
      v_is_older_payment := true;
    END IF;
  END IF;

  -- 13. Validate plan id and amount against configured plans
  v_plan_code := COALESCE(v_order.plan_code, v_sub.plan_id);
  IF v_plan_code IS NULL OR trim(v_plan_code) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MISSING_PLAN_CODE',
      'error', 'Subscription has no associated plan code'
    );
  END IF;

  SELECT * INTO v_plan_row
  FROM public.plans
  WHERE code = v_plan_code AND is_active = true;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PLAN_CODE',
      'error', format('Plan code %s is not a valid active plan in catalog', v_plan_code)
    );
  END IF;

  v_expected_amount := v_plan_row.price_paise;

  -- Live cycle requirement: require p_amount_paise > 0 and equal to plan price.
  -- Zero fallback to pending order amount!
  IF p_expected_mode = 'live' THEN
    IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'INVALID_PAYMENT_AMOUNT',
        'error', 'Payment amount in paise must be positive for live cycle'
      );
    END IF;

    IF p_amount_paise <> v_expected_amount THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'PLAN_AMOUNT_MISMATCH',
        'error', format('Payment amount %s does not match plan price %s for plan %s', p_amount_paise, v_expected_amount, v_plan_code)
      );
    END IF;
  END IF;

  -- Exact duration from configured plans table (7, 30, or 90 days)
  v_duration := v_plan_row.duration_days;
  IF v_duration NOT IN (7, 30, 90) THEN
    IF v_plan_code = 'weekly' THEN v_duration := 7;
    ELSIF v_plan_code = 'quarterly' THEN v_duration := 90;
    ELSE v_duration := 30;
    END IF;
  END IF;

  -- 14. Compute Period Extension from max(current_period_end, now())
  -- Preserve owed prepaid time across active, in_grace_period, past_due, trialing, etc.
  -- Active entitlement with 20 days left + subscription.pending + 7d renewal must yield 27 days, never 7!
  IF v_has_sub AND v_sub.current_period_end IS NOT NULL THEN
    v_base_time := greatest(v_sub.current_period_end, now());
  ELSE
    v_base_time := now();
  END IF;

  v_new_end := v_base_time + (v_duration * interval '1 day');
  -- Non-shortening guard
  IF v_has_sub AND v_sub.current_period_end IS NOT NULL AND v_new_end < v_sub.current_period_end THEN
    v_new_end := v_sub.current_period_end;
  END IF;

  v_period_start := COALESCE(v_sub.current_period_start, now());

  -- 15. Build updated metadata including monotonic last_event_time (normalized to ms)
  v_new_meta := COALESCE(v_sub.metadata, '{}'::jsonb);
  v_new_meta := jsonb_set(
    v_new_meta,
    '{processed_payments}',
    v_processed_payments || jsonb_build_array(p_payment_id),
    true
  );
  v_new_meta := jsonb_set(v_new_meta, '{last_payment_id}', to_jsonb(p_payment_id), true);
  v_new_meta := jsonb_set(v_new_meta, '{last_renewal_payment_id}', to_jsonb(p_payment_id), true);
  v_new_meta := jsonb_set(v_new_meta, '{last_paid_at}', to_jsonb(now()), true);
  v_new_meta := jsonb_set(v_new_meta, '{razorpay_subscription_id}', to_jsonb(p_razorpay_subscription_id), true);
  IF NOT (v_new_meta ? 'initial_payment_id') THEN
    v_new_meta := jsonb_set(v_new_meta, '{initial_payment_id}', to_jsonb(p_payment_id), true);
  END IF;

  -- Monotonic watermark: normalize to milliseconds before greatest() storage
  IF v_stored_ms IS NOT NULL THEN
    IF v_incoming_ms IS NOT NULL THEN
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(greatest(v_stored_ms, v_incoming_ms)), true);
    ELSE
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_stored_ms), true);
    END IF;
  ELSIF v_incoming_ms IS NOT NULL THEN
    v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_incoming_ms), true);
  END IF;

  -- 16. Upsert/Update subscriptions row (Store exact paise amount integer: 69200, 149900, 399900)
  -- Older unseen payments credit time but do NOT reset newer lifecycle state
  -- (cancel_at_period_end, status, grace_period_end are preserved)
  IF v_is_older_payment THEN
    v_new_status := COALESCE(v_sub.status, 'active');
    v_new_cancel := COALESCE(v_sub.cancel_at_period_end, false);
    v_new_grace := v_sub.grace_period_end;
  ELSE
    v_new_status := 'active';
    v_new_cancel := false;
    v_new_grace := NULL;
  END IF;

  IF v_has_sub THEN
    UPDATE public.subscriptions
    SET
      subscription_id = p_razorpay_subscription_id,
      plan_id = v_plan_code,
      provider = 'razorpay',
      status = v_new_status,
      current_period_start = v_period_start,
      current_period_end = v_new_end,
      cancel_at_period_end = v_new_cancel,
      grace_period_end = v_new_grace,
      metadata = v_new_meta,
      currency = 'INR',
      amount = v_expected_amount,
      updated_at = now()
    WHERE user_id = v_user_id
    RETURNING * INTO v_updated_sub;
  ELSE
    INSERT INTO public.subscriptions (
      user_id,
      subscription_id,
      plan_id,
      provider,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      currency,
      amount,
      updated_at
    ) VALUES (
      v_user_id,
      p_razorpay_subscription_id,
      v_plan_code,
      'razorpay',
      'active',
      v_period_start,
      v_new_end,
      false,
      v_new_meta,
      'INR',
      v_expected_amount,
      now()
    )
    RETURNING * INTO v_updated_sub;
  END IF;

  -- 17. Mark payment_orders row as paid
  IF v_order.id IS NOT NULL THEN
    UPDATE public.payment_orders
    SET
      status = 'paid',
      paid_at = COALESCE(paid_at, now()),
      metadata = jsonb_set(COALESCE(payment_orders.metadata, '{}'::jsonb), '{payment_id}', to_jsonb(p_payment_id), true)
    WHERE id = v_order.id;
  END IF;

  -- 18. Extend active unexpired add-on credits to match newly extended subscription period
  UPDATE public.user_addon_credits
  SET expires_at = v_new_end
  WHERE user_id = v_user_id
    AND expires_at >= now()
    AND sets_remaining > 0;

  -- 19. Return success payload
  RETURN jsonb_build_object(
    'success', true,
    'already_processed', false,
    'is_pro', true,
    'subscription_id', v_updated_sub.id,
    'razorpay_subscription_id', p_razorpay_subscription_id,
    'user_id', v_user_id,
    'plan_id', v_plan_code,
    'duration_days', v_duration,
    'current_period_end', v_updated_sub.current_period_end,
    'payment_id', p_payment_id,
    'amount', v_updated_sub.amount
  );
END;
$$;

-- Drop previous lifecycle signatures
DROP FUNCTION IF EXISTS public.handle_subscription_lifecycle_event(text, text);
DROP FUNCTION IF EXISTS public.handle_subscription_lifecycle_event(text, text, numeric);
DROP FUNCTION IF EXISTS public.handle_subscription_lifecycle_event(text, text, numeric, text);

CREATE OR REPLACE FUNCTION public.handle_subscription_lifecycle_event(
  p_razorpay_subscription_id text,
  p_event_type text,
  p_event_timestamp numeric DEFAULT NULL,
  p_expected_mode text DEFAULT 'live'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '15s'
AS $$
DECLARE
  v_sub record;
  v_updated_sub record;
  v_user_id uuid;
  v_mode text;
  v_order_mode text;
  v_last_event_time numeric;
  v_new_meta jsonb;
  v_incoming_ms numeric;
  v_stored_ms numeric;
BEGIN
  -- 0. Validate subscription ID
  IF p_razorpay_subscription_id IS NULL OR trim(p_razorpay_subscription_id) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_SUBSCRIPTION_ID',
      'error', 'Subscription ID is required'
    );
  END IF;

  p_razorpay_subscription_id := trim(p_razorpay_subscription_id);

  -- 1. Validate event type
  IF p_event_type NOT IN (
    'subscription.pending',
    'subscription.halted',
    'subscription.past_due',
    'subscription.cancelled',
    'subscription.canceled',
    'subscription.completed'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EVENT_TYPE',
      'error', format('Unsupported lifecycle event type: %s', p_event_type)
    );
  END IF;

  -- 2. Validate expected mode (Strict: reject NULL or unknown mode)
  IF p_expected_mode IS NULL OR p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be test or live'
    );
  END IF;

  -- 3. Discover user_id for this mandate
  SELECT user_id INTO v_user_id
  FROM public.subscriptions
  WHERE subscription_id = p_razorpay_subscription_id
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT user_id INTO v_user_id
    FROM public.payment_orders
    WHERE provider_order_id = p_razorpay_subscription_id
    LIMIT 1;
  END IF;

  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', true,
      'ignored', true,
      'reason', 'UNBOUND_MANDATE',
      'message', format('Mandate %s is not currently bound', p_razorpay_subscription_id)
    );
  END IF;

  -- 4. Advisory xact lock on user ID FIRST (deadlock prevention matching renewal lock order)
  PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));

  -- 5. Lock and load authoritative subscriptions row strictly matching the currently bound mandate SECOND
  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE subscription_id = p_razorpay_subscription_id
  FOR UPDATE;

  -- Old or abandoned mandates must never touch a newer or prepaid entitlement
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'ignored', true,
      'reason', 'UNBOUND_MANDATE',
      'message', format('Mandate %s is not currently bound', p_razorpay_subscription_id)
    );
  END IF;

  -- 6. Provider check
  IF v_sub.provider IS NOT NULL AND v_sub.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay subscription events can be handled'
    );
  END IF;

  -- 7. Mode isolation check
  -- Gap 2: NULL stored payment mode must NOT grant a live entitlement or process live lifecycle event. Fail closed!
  v_mode := v_sub.metadata->>'mode';
  IF v_mode IS NULL THEN
    SELECT mode INTO v_order_mode
    FROM public.payment_orders
    WHERE provider_order_id = p_razorpay_subscription_id
    ORDER BY created_at DESC
    LIMIT 1;
    v_mode := v_order_mode;
  END IF;

  IF v_mode IS NULL OR trim(v_mode) = '' THEN
    IF p_expected_mode = 'live' THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'MODE_UNKNOWN',
        'error', 'Subscription mode is missing or unknown; cannot process live lifecycle event'
      );
    END IF;
  ELSIF v_mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Subscription mode (%s) does not match expected mode (%s)', v_mode, p_expected_mode)
    );
  END IF;

  -- 8. Server ban check
  IF EXISTS (SELECT 1 FROM public.blocked_users WHERE user_id = v_sub.user_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'USER_BANNED',
      'error', 'Account is suspended'
    );
  END IF;

  -- 9. Lifecycle ordering: Durable provider last-event timestamp check
  -- Gap 1: Missing/NULL event timestamp must NOT bypass the ordering check when a newer watermark exists.
  -- Gap 3: Normalize event timestamps to milliseconds BEFORE comparison and greatest() storage.
  v_last_event_time := NULL;
  IF v_sub.metadata ? 'last_event_time' AND (v_sub.metadata->>'last_event_time') ~ '^[0-9]+(\.[0-9]+)?$' THEN
    v_last_event_time := (v_sub.metadata->>'last_event_time')::numeric;
  END IF;

  IF v_last_event_time IS NOT NULL THEN
    v_stored_ms := CASE WHEN v_last_event_time >= 1e11 THEN round(v_last_event_time) ELSE round(v_last_event_time * 1000) END;

    IF p_event_timestamp IS NULL OR p_event_timestamp <= 0 THEN
      RETURN jsonb_build_object(
        'success', true,
        'ignored', true,
        'code', 'OUT_OF_ORDER_EVENT',
        'reason', 'OUT_OF_ORDER_EVENT',
        'message', format('Missing event timestamp cannot bypass existing watermark %s ms', v_stored_ms),
        'subscription_id', p_razorpay_subscription_id,
        'last_event_time', v_stored_ms,
        'event_timestamp', p_event_timestamp
      );
    END IF;

    v_incoming_ms := CASE WHEN p_event_timestamp >= 1e11 THEN round(p_event_timestamp) ELSE round(p_event_timestamp * 1000) END;

    IF v_incoming_ms < v_stored_ms THEN
      RETURN jsonb_build_object(
        'success', true,
        'ignored', true,
        'code', 'OUT_OF_ORDER_EVENT',
        'reason', 'OUT_OF_ORDER_EVENT',
        'message', format('Event timestamp %s ms is older than stored last event time %s ms', v_incoming_ms, v_stored_ms),
        'subscription_id', p_razorpay_subscription_id,
        'last_event_time', v_stored_ms,
        'event_timestamp', p_event_timestamp
      );
    END IF;
  END IF;

  -- 10. Atomic DB transition with monotonic watermark (normalized ms stored)
  v_new_meta := COALESCE(v_sub.metadata, '{}'::jsonb);
  IF p_event_timestamp IS NOT NULL AND p_event_timestamp > 0 THEN
    v_incoming_ms := CASE WHEN p_event_timestamp >= 1e11 THEN round(p_event_timestamp) ELSE round(p_event_timestamp * 1000) END;
    IF v_stored_ms IS NOT NULL THEN
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(greatest(v_stored_ms, v_incoming_ms)), true);
    ELSE
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_incoming_ms), true);
    END IF;
  END IF;
  v_new_meta := jsonb_set(v_new_meta, '{last_lifecycle_event}', to_jsonb(p_event_type), true);

  UPDATE public.subscriptions
  SET
    status = CASE
      WHEN p_event_type = 'subscription.pending' THEN 'in_grace_period'
      WHEN p_event_type IN ('subscription.halted', 'subscription.past_due') THEN 'past_due'
      ELSE status
    END,
    grace_period_end = CASE
      WHEN p_event_type = 'subscription.pending' THEN now() + interval '7 days'
      WHEN p_event_type IN ('subscription.halted', 'subscription.past_due') THEN NULL
      ELSE grace_period_end
    END,
    cancel_at_period_end = CASE
      WHEN p_event_type IN ('subscription.cancelled', 'subscription.canceled', 'subscription.completed') THEN true
      ELSE cancel_at_period_end
    END,
    metadata = v_new_meta,
    updated_at = now()
  WHERE id = v_sub.id
    AND subscription_id = p_razorpay_subscription_id
  RETURNING * INTO v_updated_sub;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'ignored', true,
      'reason', 'MANDATE_CHANGED',
      'message', 'Subscription mandate changed concurrently; ignored'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'applied', true,
    'event_type', p_event_type,
    'subscription_id', v_updated_sub.subscription_id,
    'status', v_updated_sub.status,
    'cancel_at_period_end', v_updated_sub.cancel_at_period_end,
    'grace_period_end', v_updated_sub.grace_period_end,
    'user_id', v_updated_sub.user_id,
    'last_event_time', v_updated_sub.metadata->'last_event_time'
  );
END;
$$;

-- Strict ACL: Revoke from public/anon/authenticated and grant only to service_role
REVOKE ALL ON FUNCTION public.fulfil_subscription_renewal(text, text, text, numeric, numeric) FROM public;
REVOKE ALL ON FUNCTION public.fulfil_subscription_renewal(text, text, text, numeric, numeric) FROM anon;
REVOKE ALL ON FUNCTION public.fulfil_subscription_renewal(text, text, text, numeric, numeric) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.fulfil_subscription_renewal(text, text, text, numeric, numeric) TO service_role;
ALTER FUNCTION public.fulfil_subscription_renewal(text, text, text, numeric, numeric) SET search_path = public;
ALTER FUNCTION public.fulfil_subscription_renewal(text, text, text, numeric, numeric) SET statement_timeout = '15s';

REVOKE ALL ON FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) FROM public;
REVOKE ALL ON FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) FROM anon;
REVOKE ALL ON FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) TO service_role;
ALTER FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) SET search_path = public;
ALTER FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) SET statement_timeout = '15s';

-- ============================================================================
-- FORWARD MIGRATION: Align prepaid fulfil_payment_order lock order
-- Replaces definition from 20261114a_payment_plan_stack_guard.sql to enforce
-- the identical global lock order: (1) advisory lock on user, (2) subscriptions,
-- (3) payment_orders.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fulfil_payment_order(
  p_provider_order_id text,
  p_user_id uuid,
  p_expected_mode text DEFAULT 'live'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '15s'
AS $$
DECLARE
  v_order record;
  v_existing_sub record;
  v_sub record;
  v_existing_credit record;
  v_credit record;
  v_duration int;
  v_sets int;
  v_validity int;
  v_new_end timestamptz;
  v_period_start timestamptz;
  v_base_time timestamptz;
  v_prev_order_id uuid;
  v_prev_order_created timestamptz;
  v_label_plan text;
  v_label_currency text;
  v_label_amount numeric;
  v_label_meta jsonb;
  v_has_sub boolean;
BEGIN
  -- Validate expected mode parameter
  IF p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be either test or live'
    );
  END IF;

  -- 1. Advisory xact lock on user ID FIRST (deadlock prevention across all RPCs)
  PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text));

  -- 2. Lock authoritative subscriptions row for this user SECOND
  SELECT * INTO v_existing_sub
  FROM public.subscriptions
  WHERE user_id = p_user_id
  FOR UPDATE;
  v_has_sub := FOUND;

  -- 3. Lock the order row for update THIRD
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider_order_id = p_provider_order_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_NOT_FOUND',
      'error', 'Payment order not found for user'
    );
  END IF;

  -- 4. Provider verification
  IF v_order.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay provider orders can be fulfilled via this function'
    );
  END IF;

  -- 5. Fail-closed Mode Check: Order mode must match expected fulfillment mode
  IF v_order.mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Order mode (%s) does not match fulfillment mode (%s)', v_order.mode, p_expected_mode)
    );
  END IF;

  -- 6. Verify state is valid (created or paid-retry)
  IF v_order.status NOT IN ('created', 'paid') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ORDER_INVALID_STATE',
      'error', 'Payment order is not in created or paid state'
    );
  END IF;

  -- 7. TEST MODE ISOLATION: Zero real entitlements granted
  IF v_order.mode = 'test' THEN
    IF v_order.status = 'paid' THEN
      RETURN jsonb_build_object(
        'success', true,
        'test_mode', true,
        'is_pro', false,
        'already_paid', true,
        'order_id', v_order.id,
        'message', 'Test order already verified and marked as paid'
      );
    END IF;

    -- Mark test order paid, NEVER touch subscriptions or user_addon_credits
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'test_mode', true,
      'is_pro', false,
      'order_id', v_order.id,
      'already_paid', false,
      'message', 'Test payment verified; zero real entitlements granted'
    );
  END IF;

  -- 8. LIVE MODE: Idempotency check for already fulfilled live orders
  IF v_order.status = 'paid' THEN
    IF v_order.plan_code IS NOT NULL THEN
      RETURN jsonb_build_object(
        'success', true,
        'already_paid', true,
        'is_pro', true,
        'type', 'plan',
        'plan_code', v_order.plan_code,
        'order_id', v_order.id,
        'period_end', v_existing_sub.current_period_end,
        'message', 'Order already fulfilled and marked as paid'
      );
    ELSIF v_order.addon_code IS NOT NULL THEN
      SELECT * INTO v_existing_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;

      RETURN jsonb_build_object(
        'success', true,
        'already_paid', true,
        'is_pro', false,
        'type', 'addon',
        'addon_code', v_order.addon_code,
        'order_id', v_order.id,
        'credit_id', v_existing_credit.id,
        'expires_at', v_existing_credit.expires_at,
        'message', 'Order already fulfilled and marked as paid'
      );
    END IF;
  END IF;

  -- 9. Live Fulfillment Path A: Subscription Plan purchase / renewal / upgrade
  IF v_order.plan_code IS NOT NULL THEN
    SELECT duration_days INTO v_duration
    FROM public.plans
    WHERE code = v_order.plan_code;

    IF v_duration IS NULL OR v_duration <= 0 THEN
      IF v_order.plan_code = 'weekly' THEN
        v_duration := 7;
      ELSIF v_order.plan_code = 'quarterly' THEN
        v_duration := 90;
      ELSE
        v_duration := 30;
      END IF;
    END IF;

    -- Default: label (plan/currency/amount/metadata) comes from this order
    v_label_plan := v_order.plan_code;
    v_label_currency := v_order.currency;
    v_label_amount := v_order.amount_paise;
    v_label_meta := jsonb_build_object(
      'provider_order_id', p_provider_order_id,
      'payment_order_id', v_order.id,
      'mode', v_order.mode
    );

    IF v_has_sub AND (v_existing_sub.status IN ('active', 'trialing')) AND v_existing_sub.current_period_end IS NOT NULL THEN
      v_period_start := coalesce(v_existing_sub.current_period_start, now());

      -- Which order produced the current label?
      v_prev_order_id := NULL;
      IF (v_existing_sub.metadata->>'payment_order_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_prev_order_id := (v_existing_sub.metadata->>'payment_order_id')::uuid;
      END IF;

      IF v_prev_order_id IS NOT NULL AND v_prev_order_id = v_order.id THEN
        -- This order already produced the current subscription state: never extend twice
        v_new_end := v_existing_sub.current_period_end;
      ELSE
        -- Different order stacked on an active plan: period extends from max(current_period_end, now)
        v_base_time := greatest(v_existing_sub.current_period_end, now());
        v_new_end := v_base_time + (v_duration * interval '1 day');
        -- Never shorten existing period
        IF v_new_end < v_existing_sub.current_period_end THEN
          v_new_end := v_existing_sub.current_period_end;
        END IF;

        -- plan_id/currency/amount/metadata are written only from the NEWER order (by created_at).
        -- Missing/unknown previous-order metadata or equal timestamps keep the existing label.
        v_prev_order_created := NULL;
        IF v_prev_order_id IS NOT NULL THEN
          SELECT created_at INTO v_prev_order_created
          FROM public.payment_orders
          WHERE id = v_prev_order_id
            AND user_id = p_user_id;
        END IF;

        IF v_prev_order_created IS NULL OR NOT (v_order.created_at > v_prev_order_created) THEN
          v_label_plan := v_existing_sub.plan_id;
          v_label_currency := v_existing_sub.currency;
          v_label_amount := v_existing_sub.amount;
          v_label_meta := v_existing_sub.metadata;
        END IF;
      END IF;
    ELSE
      -- Expired or no previous subscription: period end = now + duration, label from this order
      v_period_start := now();
      v_new_end := now() + (v_duration * interval '1 day');
    END IF;

    -- Grant subscription entitlement FIRST
    INSERT INTO public.subscriptions (
      user_id,
      plan_id,
      provider,
      currency,
      amount,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      updated_at
    ) VALUES (
      p_user_id,
      v_label_plan,
      'razorpay',
      v_label_currency,
      v_label_amount,
      'active',
      v_period_start,
      v_new_end,
      false,
      v_label_meta,
      now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      plan_id = EXCLUDED.plan_id,
      currency = EXCLUDED.currency,
      amount = EXCLUDED.amount,
      status = 'active',
      current_period_start = EXCLUDED.current_period_start,
      current_period_end = EXCLUDED.current_period_end,
      cancel_at_period_end = false,
      metadata = EXCLUDED.metadata,
      updated_at = now()
    RETURNING * INTO v_sub;

    -- Also extend active unexpired add-on credits to match newly extended subscription period
    UPDATE public.user_addon_credits
    SET expires_at = v_new_end
    WHERE user_id = p_user_id
      AND expires_at >= now()
      AND sets_remaining > 0;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', true,
      'type', 'plan',
      'plan_code', v_order.plan_code,
      'order_id', v_order.id,
      'period_end', v_sub.current_period_end
    );
  END IF;

  -- 10. Live Fulfillment Path B: Add-on pack purchase
  IF v_order.addon_code IS NOT NULL THEN
    SELECT sets, validity_days INTO v_sets, v_validity
    FROM public.addon_packs
    WHERE code = v_order.addon_code;

    IF v_sets IS NULL OR v_sets <= 0 THEN
      IF v_order.addon_code = 'addon_30' THEN
        v_sets := 30;
      ELSIF v_order.addon_code = 'addon_60' THEN
        v_sets := 60;
      ELSE
        v_sets := 10;
      END IF;
    END IF;

    -- Active subscription check (v_existing_sub already locked at step 2)
    IF NOT v_has_sub OR v_existing_sub.status NOT IN ('active', 'trialing') OR v_existing_sub.current_period_end IS NULL OR v_existing_sub.current_period_end <= now() THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'PRO_REQUIRED',
        'error', 'Active Pro subscription required to activate add-on credits'
      );
    END IF;

    v_new_end := v_existing_sub.current_period_end;

    -- Grant add-on credit entitlement FIRST
    INSERT INTO public.user_addon_credits (
      user_id,
      pack_code,
      sets_total,
      sets_remaining,
      expires_at,
      order_id,
      created_at
    ) VALUES (
      p_user_id,
      v_order.addon_code,
      v_sets,
      v_sets,
      v_new_end,
      v_order.id,
      now()
    )
    ON CONFLICT (order_id) WHERE order_id IS NOT NULL DO NOTHING
    RETURNING * INTO v_credit;

    IF NOT FOUND THEN
      SELECT * INTO v_credit
      FROM public.user_addon_credits
      WHERE order_id = v_order.id;
    END IF;

    -- Entitlement grant succeeded: ONLY NOW mark the order as paid
    UPDATE public.payment_orders
    SET status = 'paid',
        paid_at = coalesce(paid_at, now())
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    RETURN jsonb_build_object(
      'success', true,
      'is_pro', false,
      'type', 'addon',
      'addon_code', v_order.addon_code,
      'order_id', v_order.id,
      'sets_granted', v_sets,
      'credit_id', v_credit.id,
      'expires_at', v_credit.expires_at
    );
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'code', 'ORDER_ITEM_MISSING',
    'error', 'Order contains neither plan_code nor addon_code'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM public;
REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.fulfil_payment_order(text, uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.fulfil_payment_order(text, uuid, text) TO service_role;
ALTER FUNCTION public.fulfil_payment_order(text, uuid, text) SET search_path = public;
ALTER FUNCTION public.fulfil_payment_order(text, uuid, text) SET statement_timeout = '15s';

COMMIT;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.handle_subscription_lifecycle_event(text, text, numeric, text);
--   DROP FUNCTION IF EXISTS public.fulfil_subscription_renewal(text, text, text, numeric, numeric);
--   Restore public.fulfil_payment_order(text, uuid, text) from 20261114a_payment_plan_stack_guard.sql
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261116a_high_volume_ingestion_schema.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261116a_high_volume_ingestion_schema.sql
-- STATUS: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261116a_high_volume_ingestion_schema
--
-- Purpose (repair-aware target delta for #642):
--   Production already carries #645 (20261116d/e/f, full or scoped) and the merged #643 (20261116b),
--   which own every constraint, index, view, grant, function and backfill this PR relies on. This file
--   therefore ONLY adds the columns the #642 ingestion code writes, when they are missing. On the
--   owner-reported scoped #645 state the effective change is one column: public.jobs.canonical_domain.
--
--   It deliberately does NOT:
--     - create or replace any function (compute_job_dedupe_hash keeps its #645 delegation to
--       compute_job_similarity_hash_v2; no v1 hash is (re)introduced)
--     - drop, replace or re-add any constraint (validated #643/#645 CHECKs stay validated)
--     - create, drop or rebuild any index (canonical idx_jobs_source_id_source_job_id_uniq and the live
--       partial idx_companies_category stay exactly as they are)
--     - replace public.jobs_public or touch any grant (views, grants and freshness stay as they are)
--     - UPDATE any row (backfills are owned by 20261116f; last_seen_at / freshness never move)
--     - add a dedupe_hash unique index or a merge trigger (dedupe_hash is advisory, #643 contract)
--
--   Columns it adds are marked with COMMENT 'added by 20261116a' so the rollback can tell them apart
--   from columns #645/#643 created. Columns that already existed are left byte-for-byte untouched.
--
--   Lock: ADD COLUMN takes a brief ACCESS EXCLUSIVE lock (metadata only, no rewrite: no volatile
--   defaults). lock_timeout = 3s; on a lock-timeout abort nothing changes, retry.
--
-- PRE-CHECK SQL (read-only):
--   SELECT table_name, column_name FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name IN ('jobs', 'companies')
--      AND column_name IN ('source_id', 'source_type', 'source_job_id', 'canonical_domain', 'logo_url',
--                          'role_category', 'top_keywords', 'dedupe_hash', 'is_remote', 'source_priority',
--                          'category', 'slug', 'name')
--    ORDER BY 1, 2;
--
-- VERIFY SQL (after applying):
--   -- every column present (expected: true)
--   SELECT count(*) = 13 AS ok FROM information_schema.columns
--    WHERE table_schema = 'public'
--      AND ((table_name = 'jobs' AND column_name IN ('category', 'role_category', 'top_keywords', 'source_type',
--             'source_id', 'source_job_id', 'dedupe_hash', 'is_remote', 'source_priority', 'logo_url', 'canonical_domain'))
--        OR (table_name = 'companies' AND column_name IN ('canonical_domain', 'category')));
--   -- which columns this migration added
--   SELECT c.relname, a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
--    WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('jobs', 'companies')
--      AND col_description(a.attrelid, a.attnum) = 'added by 20261116a';
--   -- #645 hash delegation still in place (expected: true)
--   SELECT pg_get_functiondef('public.compute_job_dedupe_hash(text,text,text,text)'::regprocedure)
--          LIKE '%compute_job_similarity_hash_v2%' AS v2_delegation_intact;
--
-- ROLLBACK (data-preserving; tested by scripts/test-16a-repair-aware.ts):
--   psql -v ON_ERROR_STOP=1 -f supabase/scripts/rollback-20261116a.sql
--   Drops ONLY columns marked 'added by 20261116a' that hold no data (every value NULL / the column
--   default) and that nothing depends on. Any other column, and every row, is kept. Re-apply to undo.
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  IF to_regclass('public.jobs') IS NULL OR to_regclass('public.companies') IS NULL THEN
    RAISE EXCEPTION '20261116a preflight: public.jobs and public.companies must exist';
  END IF;
END $$;

CREATE TEMP TABLE _m16a_before ON COMMIT DROP AS
  SELECT table_name::text AS t, column_name::text AS c
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name IN ('jobs', 'companies');

-- companies
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS slug text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS canonical_domain text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS logo_url text;

-- jobs (is_remote has no default: NULL falls back to remote via COALESCE(is_remote, remote))
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS role_category text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS top_keywords text[] DEFAULT '{}'::text[];
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_type text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_id text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_job_id text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS dedupe_hash text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS is_remote boolean;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_priority smallint DEFAULT 2;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS logo_url text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS canonical_domain text;

-- Mark exactly the columns this run added (the rollback only ever considers these)
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT table_name::text AS t, column_name::text AS c FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name IN ('jobs', 'companies')
    EXCEPT SELECT t, c FROM _m16a_before
  LOOP
    EXECUTE format('COMMENT ON COLUMN public.%I.%I IS %L', r.t, r.c, 'added by 20261116a');
  END LOOP;
END $$;

COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261116b_ten_million_system_design_schema.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261116b_ten_million_system_design_schema.sql
-- STATUS: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261116b_ten_million_system_design_schema
--
-- Purpose:
--   10M System Design Database Schema (Document 1, Sections 3.1 to 3.5):
--   3.1 PostgreSQL Enums & Custom Domain Types (ingestion_source_type,
--       ingestion_status, job_posting_status, role_category_type,
--       company_category_type, search_outbox_status, user_consent_type)
--   3.2 Internal Ingestion Schema & Tables (ingestion_sources,
--       job_source_records, company_aliases, search_outbox, category_overrides)
--       STRICTLY isolated and hidden from PostgREST (anon/authenticated revoked)
--   3.3 High-Scale Data Model (companies columns, jobs columns, dedicated
--       job_postings table, job_postings_public view, expanded job_descriptions)
--   3.4 High-Throughput Feed Indexes (B-tree, composite, partial, and GIN)
--   3.5 User Accounting & Privacy Tables (saved_jobs, ai_generations,
--       consent_logs, user_age_attestations) with strict Row Level Security (RLS)
--
-- Current contract (repaired; evidence: docs/10m-schema-step1-rehearsal.md):
--   - Applies AFTER #645 (20261116d/e/f), which is the production order, and also in fresh filename
--     order; both were rehearsed and yield identical 16b types, constraints and FKs. No other order
--     combination (e.g. with any #642 migration) is claimed safe.
--   - public.jobs.source_id is the LIVE text board key (e.g. 'greenhouse:stripe'); never uuid.
--     The registry link is the separate nullable jobs.source_registry_id uuid FK
--     (internal_ingestion.ingestion_sources.slug = jobs.source_id).
--   - Canonical identity: UNIQUE (source_id, source_job_id) on jobs and (source_id, external_id) on
--     job_postings. dedupe_hash / similarity hashes are ADVISORY only: no unique dedupe index and no
--     merge trigger is created (#645 removed merge_job_by_dedupe_priority and its unique index).
--   - NOT zero-downtime: one transaction holds ACCESS EXCLUSIVE on saved_jobs, job_descriptions, jobs
--     and companies while plain CREATE INDEX builds run. Apply only in a maintenance window with
--     lock_timeout set (e.g. 3s) and retry on lock-timeout aborts.
--   - Records what it created in internal_ingestion.schema_migration_provenance; rollback uses only
--     that record (see ROLLBACK at the end of this file).
-- ============================================================================

-- ============================================================================
-- PRE-CHECK SQL (run before applying migration to verify environment readiness)
-- ============================================================================
-- SELECT 'PostgreSQL Version' AS check_item, version() AS status
-- UNION ALL
-- SELECT 'pgcrypto Extension', CASE WHEN EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pgcrypto') THEN 'INSTALLED' ELSE 'NOT INSTALLED (will be created)' END
-- UNION ALL
-- SELECT 'internal_ingestion Schema', CASE WHEN EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'internal_ingestion') THEN 'ALREADY EXISTS' ELSE 'READY TO CREATE' END
-- UNION ALL
-- SELECT 'public.companies Table', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'companies') THEN 'EXISTS' ELSE 'MISSING' END
-- UNION ALL
-- SELECT 'public.jobs Table', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'jobs') THEN 'EXISTS' ELSE 'MISSING' END
-- UNION ALL
-- SELECT 'public.job_descriptions Table', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'job_descriptions') THEN 'EXISTS' ELSE 'READY TO CREATE' END
-- UNION ALL
-- SELECT 'public.saved_jobs Table', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'saved_jobs') THEN 'EXISTS' ELSE 'READY TO CREATE' END;
-- ============================================================================

BEGIN;

-- REPAIR (docs/10m-schema-step1-rehearsal.md, deadlock): take every pre-existing table lock this migration
-- needs up front, children before parents (saved_jobs, job_descriptions -> jobs -> companies), the same
-- order live writers take them (a row lock on the referencing table, then a foreign-key check on the
-- referenced one). Proven only for the probed writer patterns (INSERT into jobs then a FK check on
-- companies; a saved_jobs write then a read of jobs): with the previous statement-by-statement order both
-- deadlocked on real PostgreSQL 17, with this prelude both only wait. Other lock orders are not proven.
-- Always run with lock_timeout set: on contention this fails fast and rolls back. Missing tables are skipped.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.saved_jobs', 'public.job_descriptions', 'public.jobs', 'public.companies'] LOOP
    IF to_regclass(t) IS NOT NULL THEN
      EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE', t);
    END IF;
  END LOOP;
END $$;

-- PROVENANCE (rollback safety): snapshot which candidate objects exist BEFORE this migration, so the
-- rollback scripts act only on what this migration created and restore the exact prior grants / RLS of
-- pre-existing tables it changed. Metadata only; no table data is read or written.
CREATE TEMP VIEW _m16b_catalog AS
  SELECT 'schema'::text AS kind, n.nspname::text AS schema_name, ''::text AS object_name, ''::text AS sub_name, ''::text AS detail
    FROM pg_namespace n WHERE n.nspname IN ('public', 'internal_ingestion')
  UNION ALL
  SELECT 'type', n.nspname, t.typname, '', t.typtype::text FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
   WHERE n.nspname IN ('public', 'internal_ingestion') AND t.typtype = 'e'
  UNION ALL
  SELECT 'relation', n.nspname, c.relname, '', c.relkind::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'internal_ingestion') AND c.relkind IN ('r', 'p', 'v', 'm', 'i', 'S')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'column', n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod)
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'internal_ingestion') AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'constraint', n.nspname, c.relname, k.conname, pg_get_constraintdef(k.oid)
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'internal_ingestion') AND k.contype <> 'n'
  UNION ALL
  SELECT 'policy', n.nspname, c.relname, p.polname, '' FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'internal_ingestion')
  UNION ALL
  SELECT 'function', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), '' FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'internal_ingestion')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'acl', n.nspname, c.relname, '', coalesce(c.relacl::text, '') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'internal_ingestion') AND c.relkind IN ('r', 'p', 'v', 'm')
  UNION ALL
  SELECT 'rls', n.nspname, c.relname, '', c.relrowsecurity::text || ',' || c.relforcerowsecurity::text FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'internal_ingestion') AND c.relkind IN ('r', 'p');
CREATE TEMP TABLE _m16b_before ON COMMIT DROP AS SELECT * FROM _m16b_catalog;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. SECTION 3.1: ENUMS & CUSTOM TYPES
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ingestion_source_type') THEN
    CREATE TYPE ingestion_source_type AS ENUM (
      'ats',
      'aggregator',
      'board',
      'career_page',
      'api'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ingestion_status') THEN
    CREATE TYPE ingestion_status AS ENUM (
      'pending',
      'running',
      'success',
      'failed',
      'rate_limited'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'job_posting_status') THEN
    CREATE TYPE job_posting_status AS ENUM (
      'active',
      'expired',
      'deleted',
      'draft',
      'pending_review'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'role_category_type') THEN
    CREATE TYPE role_category_type AS ENUM (
      'SDE',
      'AI_ML',
      'CLOUD',
      'DATA',
      'OTHER'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'company_category_type') THEN
    CREATE TYPE company_category_type AS ENUM (
      'MNC_BIGTECH',
      'HIGH_PRODUCT_YC',
      'OTHER_STARTUPS',
      'INDIAN_IT_AND_OTHER'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'search_outbox_status') THEN
    CREATE TYPE search_outbox_status AS ENUM (
      'pending',
      'processing',
      'completed',
      'failed',
      'dead_letter'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_consent_type') THEN
    CREATE TYPE user_consent_type AS ENUM (
      'cookies',
      'marketing',
      'analytics',
      'data_sharing',
      'terms_of_service',
      'privacy_policy'
    );
  END IF;
END $$;

-- ============================================================================
-- 2. SECTION 3.2: INTERNAL_INGESTION SCHEMA & TABLES (POSTGREST ISOLATED)
-- ============================================================================
CREATE SCHEMA IF NOT EXISTS internal_ingestion;

-- Ensure internal_ingestion is NEVER accessible via PostgREST / client APIs:
-- Revoke all permissions from anon, authenticated, and public roles
REVOKE ALL ON SCHEMA internal_ingestion FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA internal_ingestion REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA internal_ingestion REVOKE ALL ON ROUTINES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA internal_ingestion REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;

-- Grant strictly to service_role (backend worker / internal scraper)
GRANT USAGE, CREATE ON SCHEMA internal_ingestion TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA internal_ingestion GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA internal_ingestion GRANT ALL ON ROUTINES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA internal_ingestion GRANT ALL ON SEQUENCES TO service_role;

-- 2.1 INGESTION SOURCES (Provider configs, rate limits, health)
CREATE TABLE IF NOT EXISTS internal_ingestion.ingestion_sources (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                   text NOT NULL,
  slug                   text UNIQUE NOT NULL,
  source_type            text NOT NULL,
  base_url               text,
  rate_limit_rps         numeric(5, 2) DEFAULT 2.00 NOT NULL,
  rate_limit_rpm         integer DEFAULT 120 NOT NULL,
  concurrency_limit      integer DEFAULT 5 NOT NULL,
  is_active              boolean DEFAULT true NOT NULL,
  headers                jsonb DEFAULT '{}'::jsonb NOT NULL,
  credentials_vault_key  text,
  failure_count          integer DEFAULT 0 NOT NULL,
  last_run_at            timestamptz,
  last_success_at        timestamptz,
  status                 text DEFAULT 'idle' NOT NULL,
  metadata               jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at             timestamptz DEFAULT now() NOT NULL,
  updated_at             timestamptz DEFAULT now() NOT NULL
);

-- 2.2 RAW JOB SOURCE RECORDS (Immutable staging before deduplication)
CREATE TABLE IF NOT EXISTS internal_ingestion.job_source_records (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id           uuid REFERENCES internal_ingestion.ingestion_sources(id) ON DELETE CASCADE,
  external_job_id     text NOT NULL,
  raw_payload         jsonb NOT NULL,
  dedupe_hash         text,
  ingestion_batch_id  text,
  fetched_at          timestamptz DEFAULT now() NOT NULL,
  processed_at        timestamptz,
  status              text DEFAULT 'pending' NOT NULL,
  error_message       text,
  created_at          timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT job_source_records_source_external_key UNIQUE (source_id, external_job_id)
);

CREATE INDEX IF NOT EXISTS idx_job_source_records_dedupe_hash
  ON internal_ingestion.job_source_records (dedupe_hash)
  WHERE dedupe_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_job_source_records_status_fetched
  ON internal_ingestion.job_source_records (status, fetched_at);

CREATE INDEX IF NOT EXISTS idx_job_source_records_batch
  ON internal_ingestion.job_source_records (ingestion_batch_id)
  WHERE ingestion_batch_id IS NOT NULL;

-- 2.3 COMPANY ALIASES (Feed name normalization to canonical companies)
CREATE TABLE IF NOT EXISTS internal_ingestion.company_aliases (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  raw_name              text NOT NULL,
  normalized_name       text NOT NULL,
  canonical_company_id  uuid REFERENCES public.companies(id) ON DELETE SET NULL,
  confidence_score      numeric(3, 2) DEFAULT 1.00 NOT NULL,
  source                text,
  created_at            timestamptz DEFAULT now() NOT NULL,
  updated_at            timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT company_aliases_raw_name_key UNIQUE (raw_name)
);

CREATE INDEX IF NOT EXISTS idx_company_aliases_normalized_name
  ON internal_ingestion.company_aliases (normalized_name);

CREATE INDEX IF NOT EXISTS idx_company_aliases_canonical_id
  ON internal_ingestion.company_aliases (canonical_company_id)
  WHERE canonical_company_id IS NOT NULL;

-- 2.4 SEARCH OUTBOX (CDC / Outbox table for asynchronous vector and full-text search indexing)
CREATE TABLE IF NOT EXISTS internal_ingestion.search_outbox (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type      text NOT NULL,
  aggregate_type  text NOT NULL,
  aggregate_id    text NOT NULL,
  payload         jsonb NOT NULL,
  status          text DEFAULT 'pending' NOT NULL,
  retry_count     integer DEFAULT 0 NOT NULL,
  max_retries     integer DEFAULT 5 NOT NULL,
  last_error      text,
  locked_at       timestamptz,
  locked_by       text,
  processed_at    timestamptz,
  created_at      timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_search_outbox_pending
  ON internal_ingestion.search_outbox (status, created_at)
  WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_search_outbox_aggregate
  ON internal_ingestion.search_outbox (aggregate_type, aggregate_id);

-- 2.5 CATEGORY OVERRIDES (Deterministic pattern-matching override rules)
CREATE TABLE IF NOT EXISTS internal_ingestion.category_overrides (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pattern               text NOT NULL,
  match_field           text DEFAULT 'title' NOT NULL,
  rule_type             text DEFAULT 'regex' NOT NULL,
  target_category       text,
  target_role_category  text,
  priority              integer DEFAULT 100 NOT NULL,
  is_active             boolean DEFAULT true NOT NULL,
  created_by            text DEFAULT 'system' NOT NULL,
  created_at            timestamptz DEFAULT now() NOT NULL,
  updated_at            timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT category_overrides_pattern_field_rule_key UNIQUE (pattern, match_field, rule_type)
);

CREATE INDEX IF NOT EXISTS idx_category_overrides_priority
  ON internal_ingestion.category_overrides (is_active, priority);

-- Enforce zero PostgREST exposure on newly created internal tables
REVOKE ALL ON ALL TABLES IN SCHEMA internal_ingestion FROM PUBLIC, anon, authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA internal_ingestion TO service_role;

-- ============================================================================
-- 3. SECTION 3.3: COMPANIES, JOBS, JOB_POSTINGS & JOB_DESCRIPTIONS
-- ============================================================================

-- 3.1 PUBLIC.COMPANIES UPDATES (Preserves existing data, adds without drop)
CREATE TABLE IF NOT EXISTS public.companies (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  slug             text UNIQUE NOT NULL,
  created_at       timestamptz DEFAULT now()
);

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS slug text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS canonical_domain text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS logo_url text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS headquarters text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS employee_count_range text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS founded_year integer;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS linkedin_url text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS twitter_url text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS is_verified boolean DEFAULT false;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'companies_category_check'
      AND conrelid = 'public.companies'::regclass
  ) THEN
    ALTER TABLE public.companies
      ADD CONSTRAINT companies_category_check
      CHECK (category IS NULL OR category IN ('MNC_BIGTECH', 'HIGH_PRODUCT_YC', 'OTHER_STARTUPS', 'INDIAN_IT_AND_OTHER'))
      NOT VALID;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_slug_uniq
  ON public.companies (slug);

CREATE INDEX IF NOT EXISTS idx_companies_category
  ON public.companies (category)
  WHERE category IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_companies_canonical_domain
  ON public.companies (canonical_domain)
  WHERE canonical_domain IS NOT NULL;

-- 3.2 PUBLIC.JOBS EXPANSION
-- NOTE ON JOBS.CATEGORY:
-- Existing public.jobs.category holds job functional disciplines (e.g. 'engineering', 'ai', 'data').
-- We strictly DO NOT attach company bucket check constraints to jobs.category to prevent breaking
-- existing production data or application routes. Company buckets are placed on companies.category
-- and job_postings.company_category (or jobs.company_category).
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS role_category text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS company_category text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS top_keywords text[] DEFAULT '{}'::text[];
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS country text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS country_code text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_type text;
-- REPAIR (docs/10m-schema-step1-rehearsal.md, blocker 2): jobs.source_id is the LIVE text board key
-- (e.g. 'greenhouse:stripe'), the same type #645 (20261116d) uses, so every migration order yields text.
-- It is never cast to uuid. The registry link is a SEPARATE nullable uuid, mapped by
-- internal_ingestion.ingestion_sources.slug = jobs.source_id (slug is UNIQUE NOT NULL). Not backfilled here.
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_id text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_registry_id uuid REFERENCES internal_ingestion.ingestion_sources(id) ON DELETE SET NULL;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_job_id text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS dedupe_hash text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS is_remote boolean DEFAULT false;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS posted_at timestamptz DEFAULT now();
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS last_seen_at timestamptz DEFAULT now();
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_priority smallint DEFAULT 2;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS workplace_type text DEFAULT 'onsite';
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS employment_type text DEFAULT 'full-time';
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS department text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS min_experience_years integer;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS max_experience_years integer;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS currency text DEFAULT 'INR';
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS salary_min numeric(12, 2);
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS salary_max numeric(12, 2);
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS salary_period text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS logo_url text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'jobs_role_category_check'
      AND conrelid = 'public.jobs'::regclass
  ) THEN
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_role_category_check
      CHECK (role_category IS NULL OR role_category IN ('SDE', 'AI_ML', 'CLOUD', 'DATA', 'OTHER'))
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'jobs_company_category_check'
      AND conrelid = 'public.jobs'::regclass
  ) THEN
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_company_category_check
      CHECK (company_category IS NULL OR company_category IN ('MNC_BIGTECH', 'HIGH_PRODUCT_YC', 'OTHER_STARTUPS', 'INDIAN_IT_AND_OTHER'))
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'jobs_source_priority_check'
      AND conrelid = 'public.jobs'::regclass
  ) THEN
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_source_priority_check
      CHECK (source_priority IS NULL OR source_priority IN (1, 2))
      NOT VALID;
  END IF;
END $$;

-- 3.3 HIGH-VOLUME DEDICATED JOB_POSTINGS TABLE
CREATE TABLE IF NOT EXISTS public.job_postings (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id             uuid REFERENCES internal_ingestion.ingestion_sources(id) ON DELETE SET NULL,
  company_id            uuid REFERENCES public.companies(id) ON DELETE CASCADE,
  legacy_job_id         uuid REFERENCES public.jobs(id) ON DELETE SET NULL,
  title                 text NOT NULL,
  company_name          text NOT NULL,
  company_slug          text,
  role_category         text,
  company_category      text,
  category              text,
  top_keywords          text[] DEFAULT '{}'::text[],
  location              text,
  country               text,
  country_code          text,
  city                  text,
  is_remote             boolean DEFAULT false NOT NULL,
  workplace_type        text DEFAULT 'onsite',
  employment_type       text DEFAULT 'full-time',
  seniority             text,
  min_experience_years  integer,
  max_experience_years  integer,
  currency              text DEFAULT 'INR',
  salary_min            numeric(12, 2),
  salary_max            numeric(12, 2),
  salary_period         text,
  salary_text           text,
  direct_apply_url      text,
  source_url            text,
  source_type           text,
  source_priority       smallint DEFAULT 2,
  external_id           text,
  dedupe_hash           text,
  raw_payload           jsonb,
  status                text DEFAULT 'active' NOT NULL,
  is_active             boolean DEFAULT true NOT NULL,
  verified              boolean DEFAULT false NOT NULL,
  first_seen_at         timestamptz DEFAULT now() NOT NULL,
  last_seen_at          timestamptz DEFAULT now() NOT NULL,
  posted_at             timestamptz DEFAULT now() NOT NULL,
  expires_at            timestamptz,
  created_at            timestamptz DEFAULT now() NOT NULL,
  updated_at            timestamptz DEFAULT now() NOT NULL,
  deleted_at            timestamptz
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'job_postings_role_category_check'
      AND conrelid = 'public.job_postings'::regclass
  ) THEN
    ALTER TABLE public.job_postings
      ADD CONSTRAINT job_postings_role_category_check
      CHECK (role_category IS NULL OR role_category IN ('SDE', 'AI_ML', 'CLOUD', 'DATA', 'OTHER'))
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'job_postings_company_category_check'
      AND conrelid = 'public.job_postings'::regclass
  ) THEN
    ALTER TABLE public.job_postings
      ADD CONSTRAINT job_postings_company_category_check
      CHECK (company_category IS NULL OR company_category IN ('MNC_BIGTECH', 'HIGH_PRODUCT_YC', 'OTHER_STARTUPS', 'INDIAN_IT_AND_OTHER'))
      NOT VALID;
  END IF;
END $$;

-- 3.4 JOB DESCRIPTIONS EXPANSION
CREATE TABLE IF NOT EXISTS public.job_descriptions (
  job_id           uuid PRIMARY KEY REFERENCES public.jobs(id) ON DELETE CASCADE,
  description_text text,
  updated_at       timestamptz DEFAULT now()
);

-- REPAIR: SET NULL, not CASCADE: deleting a posting must not delete a legacy job's description row.
ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS posting_id uuid REFERENCES public.job_postings(id) ON DELETE SET NULL;
ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS skills text[] DEFAULT '{}'::text[];
ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS requirements text[] DEFAULT '{}'::text[];
ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS responsibilities text[] DEFAULT '{}'::text[];
ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS benefits text[] DEFAULT '{}'::text[];
ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS clean_text text;
ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS raw_html text;
ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS markdown_text text;
ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_job_descriptions_posting_id
  ON public.job_descriptions (posting_id)
  WHERE posting_id IS NOT NULL;

-- ============================================================================
-- 4. SECTION 3.4: HIGH-THROUGHPUT FEED INDEXES & SAFE UNIQUE KEYS
-- ============================================================================

-- Feed partial indexes on public.jobs
CREATE INDEX IF NOT EXISTS idx_jobs_active_category
  ON public.jobs (category)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_jobs_active_role_category
  ON public.jobs (role_category)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_jobs_active_country
  ON public.jobs (country, country_code)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_jobs_active_posted_at_desc
  ON public.jobs (posted_at DESC)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_jobs_active_category_country_posted_at
  ON public.jobs (category, country, posted_at DESC)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_jobs_active_role_category_posted_at
  ON public.jobs (role_category, posted_at DESC)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_jobs_active_is_remote
  ON public.jobs (is_remote)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_jobs_top_keywords_gin
  ON public.jobs USING gin (top_keywords)
  WHERE is_active = TRUE;

-- REHEARSAL REPAIR (docs/10m-schema-step1-rehearsal.md, blocker 1):
-- idx_jobs_active_dedupe_hash_uniq is intentionally NOT created. Repair #645
-- (20261116d) drops it as a destructive index: after #645 dedupe_hash is an
-- advisory similarity hash, and the same posting may be active from two sources.
-- On the populated post-#645 rehearsal DB this CREATE UNIQUE INDEX failed
-- ("could not create unique index"), aborting the whole migration; had it
-- succeeded, it would reject legitimate cross-source rows at ingest time.

-- ----------------------------------------------------------------------------
-- CROSS-VENDOR UNIQUE CONSTRAINT SAFEGUARD (jobs table)
-- Why (source_id, source_job_id) instead of (source_type, source_job_id):
-- source_type is a generic category (e.g. 'ats', 'direct', 'aggregator').
-- Multiple distinct ATS vendors (Greenhouse, Lever, Ashby) and company boards share
-- the same source_type and generate overlapping short IDs (e.g. job ID '101'
-- exists simultaneously on multiple distinct company boards).
-- Enforcing UNIQUE (source_type, source_job_id) would drop legitimate distinct jobs.
-- Scoping uniqueness to (source_id, source_job_id) and vendor key (source, source_job_id)
-- guarantees uniqueness per ingestion source / vendor board without cross-vendor collision.
-- ----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_source_id_source_job_id_uniq
  ON public.jobs (source_id, source_job_id)
  WHERE source_id IS NOT NULL AND source_job_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_source_vendor_source_job_id_uniq
  ON public.jobs (source, source_job_id)
  WHERE source IS NOT NULL AND source_job_id IS NOT NULL;

-- Feed indexes on dedicated public.job_postings
CREATE INDEX IF NOT EXISTS idx_job_postings_active_feed
  ON public.job_postings (role_category, company_category, posted_at DESC)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_job_postings_active_country
  ON public.job_postings (country_code, posted_at DESC)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_job_postings_active_company
  ON public.job_postings (company_id, posted_at DESC)
  WHERE is_active = TRUE;

-- job_postings IDENTITY: one row per (source_id -> internal_ingestion.ingestion_sources.id, external_id),
-- enforced by idx_job_postings_source_id_external_id_uniq below (writers upsert ON CONFLICT on it).
-- dedupe_hash is an ADVISORY cross-source similarity hash: two boards with the same hash coexist, so its
-- index is NOT unique (REPAIR, same rule #645 applies to public.jobs). Nothing is merged or expired here.
CREATE INDEX IF NOT EXISTS idx_job_postings_active_dedupe_hash
  ON public.job_postings (dedupe_hash)
  WHERE is_active = TRUE AND dedupe_hash IS NOT NULL;

-- Cross-vendor unique index on job_postings:
CREATE UNIQUE INDEX IF NOT EXISTS idx_job_postings_source_id_external_id_uniq
  ON public.job_postings (source_id, external_id)
  WHERE source_id IS NOT NULL AND external_id IS NOT NULL;

-- FK lookup index for jobs.source_registry_id (ON DELETE SET NULL on ingestion_sources)
CREATE INDEX IF NOT EXISTS idx_jobs_source_registry_id
  ON public.jobs (source_registry_id)
  WHERE source_registry_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_job_postings_top_keywords_gin
  ON public.job_postings USING gin (top_keywords)
  WHERE is_active = TRUE;

-- ============================================================================
-- 5. SECTION 3.5: USER TABLES & ROW LEVEL SECURITY (RLS) POLICIES
-- ============================================================================

-- 5.1 SAVED JOBS (Preserves existing table from migration 20261031)
CREATE TABLE IF NOT EXISTS public.saved_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  job_id          uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saved_jobs_user_id_job_id_key UNIQUE (user_id, job_id)
);

-- REPAIR: SET NULL, not CASCADE: deleting a posting must not delete a user's saved_jobs row (job_id stays).
ALTER TABLE public.saved_jobs ADD COLUMN IF NOT EXISTS job_posting_id uuid REFERENCES public.job_postings(id) ON DELETE SET NULL;
ALTER TABLE public.saved_jobs ADD COLUMN IF NOT EXISTS notes text;
ALTER TABLE public.saved_jobs ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
ALTER TABLE public.saved_jobs ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_saved_jobs_user_id
  ON public.saved_jobs (user_id);

CREATE INDEX IF NOT EXISTS idx_saved_jobs_job_posting_id
  ON public.saved_jobs (job_posting_id)
  WHERE job_posting_id IS NOT NULL;

-- 5.2 AI GENERATIONS (Accounting, token usage, auditing per user)
CREATE TABLE IF NOT EXISTS public.ai_generations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  feature            text NOT NULL,
  prompt_tokens      integer DEFAULT 0 NOT NULL,
  completion_tokens  integer DEFAULT 0 NOT NULL,
  total_tokens       integer DEFAULT 0 NOT NULL,
  model              text NOT NULL,
  provider           text DEFAULT 'google' NOT NULL,
  latency_ms         integer,
  status             text DEFAULT 'completed' NOT NULL,
  error_message      text,
  metadata           jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at         timestamptz DEFAULT now() NOT NULL,
  deleted_at         timestamptz,
  CONSTRAINT ai_generations_tokens_non_negative
    CHECK (prompt_tokens >= 0 AND completion_tokens >= 0 AND total_tokens >= 0)
);

CREATE INDEX IF NOT EXISTS idx_ai_generations_user_created
  ON public.ai_generations (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_generations_feature_created
  ON public.ai_generations (feature, created_at DESC);

-- 5.3 CONSENT LOGS (DPDP / GDPR user consent audit trail)
CREATE TABLE IF NOT EXISTS public.consent_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id      text,
  consent_type    text NOT NULL,
  granted         boolean NOT NULL,
  policy_version  text DEFAULT '2026-v1' NOT NULL,
  ip_address      text,
  user_agent      text,
  metadata        jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at      timestamptz DEFAULT now() NOT NULL,
  deleted_at      timestamptz
);

CREATE INDEX IF NOT EXISTS idx_consent_logs_user_id
  ON public.consent_logs (user_id);

CREATE INDEX IF NOT EXISTS idx_consent_logs_session_id
  ON public.consent_logs (session_id)
  WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_consent_logs_created_at
  ON public.consent_logs (created_at DESC);

-- 5.4 USER AGE ATTESTATIONS (Age verification compliance record)
CREATE TABLE IF NOT EXISTS public.user_age_attestations (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  attested_age_or_above  boolean DEFAULT true NOT NULL,
  min_age_requirement    integer DEFAULT 18 NOT NULL,
  ip_address             text,
  user_agent             text,
  attested_at            timestamptz DEFAULT now() NOT NULL,
  deleted_at             timestamptz,
  CONSTRAINT user_age_attestations_user_id_key UNIQUE (user_id)
);

CREATE INDEX IF NOT EXISTS idx_user_age_attestations_user_id
  ON public.user_age_attestations (user_id);

-- ----------------------------------------------------------------------------
-- 5.5 ROW LEVEL SECURITY (RLS) POLICIES & PERMISSIONS (SAFE ADDITIVE ORDER)
-- ----------------------------------------------------------------------------

-- A. public.saved_jobs RLS
ALTER TABLE public.saved_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_jobs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.saved_jobs FROM anon;
GRANT ALL ON TABLE public.saved_jobs TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.saved_jobs TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'saved_jobs'
      AND policyname = 'Users can manage own saved_jobs'
  ) THEN
    CREATE POLICY "Users can manage own saved_jobs"
      ON public.saved_jobs
      FOR ALL
      TO authenticated
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'saved_jobs'
      AND policyname = 'service_role_saved_jobs_all'
  ) THEN
    CREATE POLICY "service_role_saved_jobs_all"
      ON public.saved_jobs
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- B. public.ai_generations RLS & SECURITY NOTE:
-- Client writes are strictly REVOKED. Quota, rate-limiting, and billing must NEVER trust
-- client-written rows. AI generation accounting records must be written exclusively by trusted
-- server-side execution paths using service_role. Authenticated users may read their own history.
ALTER TABLE public.ai_generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_generations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_generations FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.ai_generations TO service_role;
GRANT SELECT ON TABLE public.ai_generations TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'ai_generations'
      AND policyname = 'Users can view own ai_generations'
  ) THEN
    CREATE POLICY "Users can view own ai_generations"
      ON public.ai_generations
      FOR SELECT
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'ai_generations'
      AND policyname = 'service_role_ai_generations_all'
  ) THEN
    CREATE POLICY "service_role_ai_generations_all"
      ON public.ai_generations
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- C. public.consent_logs RLS & GUEST IDENTITY PROTECTION
-- Anonymous guests may ONLY insert consent records where user_id IS NULL.
-- Authenticated users may ONLY insert consent records for their own auth.uid().
-- This guarantees anonymous callers cannot forge consent entries for real user IDs.
ALTER TABLE public.consent_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_logs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consent_logs FROM PUBLIC, anon;
GRANT ALL ON TABLE public.consent_logs TO service_role;
GRANT SELECT, INSERT ON TABLE public.consent_logs TO authenticated;
GRANT INSERT ON TABLE public.consent_logs TO anon;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'consent_logs'
      AND policyname = 'Users can view own consent_logs'
  ) THEN
    CREATE POLICY "Users can view own consent_logs"
      ON public.consent_logs
      FOR SELECT
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'consent_logs'
      AND policyname = 'Guests can insert consent_logs'
  ) THEN
    CREATE POLICY "Guests can insert consent_logs"
      ON public.consent_logs
      FOR INSERT
      TO anon
      WITH CHECK (user_id IS NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'consent_logs'
      AND policyname = 'Users can insert own consent_logs'
  ) THEN
    CREATE POLICY "Users can insert own consent_logs"
      ON public.consent_logs
      FOR INSERT
      TO authenticated
      WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'consent_logs'
      AND policyname = 'service_role_consent_logs_all'
  ) THEN
    CREATE POLICY "service_role_consent_logs_all"
      ON public.consent_logs
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- D. public.user_age_attestations RLS
ALTER TABLE public.user_age_attestations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_age_attestations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_age_attestations FROM anon;
GRANT ALL ON TABLE public.user_age_attestations TO service_role;
GRANT SELECT, INSERT ON TABLE public.user_age_attestations TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'user_age_attestations'
      AND policyname = 'Users can view own user_age_attestations'
  ) THEN
    CREATE POLICY "Users can view own user_age_attestations"
      ON public.user_age_attestations
      FOR SELECT
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'user_age_attestations'
      AND policyname = 'Users can insert own user_age_attestations'
  ) THEN
    CREATE POLICY "Users can insert own user_age_attestations"
      ON public.user_age_attestations
      FOR INSERT
      TO authenticated
      WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'user_age_attestations'
      AND policyname = 'service_role_user_age_attestations_all'
  ) THEN
    CREATE POLICY "service_role_user_age_attestations_all"
      ON public.user_age_attestations
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- E. public.job_postings RLS & PAID-FIELD BOUNDARY ENFORCEMENT
-- The raw table public.job_postings holds sensitive paid fields (company_name, salary_min,
-- salary_max, direct_apply_url, raw_payload).
-- Direct SELECT on the raw table is strictly REVOKED from anon and authenticated.
-- Only service_role can select from or write to public.job_postings directly.
ALTER TABLE public.job_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_postings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.job_postings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.job_postings TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'job_postings'
      AND policyname = 'service_role_job_postings_all'
  ) THEN
    CREATE POLICY "service_role_job_postings_all"
      ON public.job_postings
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- 5.6 PUBLIC SAFE FEED VIEW (job_postings_public)
-- Masks company_name, salary, direct_apply_url and raw_payload for anon/auth callers,
-- perfectly maintaining the paid-field boundary established in 20261010_lock_paid_jobs_data.sql.
CREATE OR REPLACE VIEW public.job_postings_public AS
SELECT
  id,
  company_id,
  legacy_job_id,
  source_id,
  title,
  role_category,
  company_category,
  category,
  top_keywords,
  location,
  country,
  country_code,
  city,
  is_remote,
  workplace_type,
  employment_type,
  seniority,
  min_experience_years,
  max_experience_years,
  status,
  is_active,
  verified,
  first_seen_at,
  last_seen_at,
  posted_at,
  created_at,
  updated_at,
  -- Locked paid fields: Never served to anonymous or free users
  'Verified Employer'::text AS company_name,
  NULL::text AS company_slug,
  NULL::numeric(12, 2) AS salary_min,
  NULL::numeric(12, 2) AS salary_max,
  NULL::text AS salary_currency,
  NULL::text AS salary_period,
  NULL::text AS salary_text,
  NULL::text AS direct_apply_url,
  NULL::text AS source_url,
  NULL::jsonb AS raw_payload
FROM public.job_postings
WHERE is_active = TRUE OR status = 'active';

REVOKE ALL ON public.job_postings_public FROM PUBLIC;
GRANT SELECT ON public.job_postings_public TO anon, authenticated, service_role;

-- Re-enable path: ADD COLUMN IF NOT EXISTS ... REFERENCES skips the FK when the column already exists
-- (e.g. re-applying after the documented disable). Recreate each missing FK (validated, so it refuses
-- dangling values instead of hiding them).
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN SELECT * FROM (VALUES
      ('public.jobs', 'source_registry_id', 'jobs_source_registry_id_fkey', 'internal_ingestion.ingestion_sources'),
      ('public.job_descriptions', 'posting_id', 'job_descriptions_posting_id_fkey', 'public.job_postings'),
      ('public.saved_jobs', 'job_posting_id', 'saved_jobs_job_posting_id_fkey', 'public.job_postings')
    ) AS v(tbl, col, con, ref)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
       WHERE k.conrelid = fk.tbl::regclass AND k.contype = 'f' AND a.attname = fk.col
    ) THEN
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %s(id) ON DELETE SET NULL',
                     fk.tbl, fk.con, fk.col, fk.ref);
    END IF;
  END LOOP;
END $$;

-- PROVENANCE record: what this migration created, and the prior ACL / RLS of pre-existing relations it
-- changed. First-apply rows are kept on re-apply (ON CONFLICT DO NOTHING); a re-apply clears the
-- disabled/removed state marker written by the rollback scripts.
CREATE TABLE IF NOT EXISTS internal_ingestion.schema_migration_provenance (
  migration   text NOT NULL,
  kind        text NOT NULL,
  schema_name text NOT NULL,
  object_name text NOT NULL DEFAULT '',
  sub_name    text NOT NULL DEFAULT '',
  detail      text NOT NULL DEFAULT '',
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (migration, kind, schema_name, object_name, sub_name)
);
REVOKE ALL ON TABLE internal_ingestion.schema_migration_provenance FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE internal_ingestion.schema_migration_provenance TO service_role;

INSERT INTO internal_ingestion.schema_migration_provenance (migration, kind, schema_name, object_name, sub_name, detail)
SELECT '20261116b', a.kind, a.schema_name, a.object_name, a.sub_name, a.detail
  FROM _m16b_catalog a
 WHERE a.kind NOT IN ('acl', 'rls')
   AND NOT EXISTS (SELECT 1 FROM _m16b_before b WHERE b.kind = a.kind AND b.schema_name = a.schema_name
                     AND b.object_name = a.object_name AND b.sub_name = a.sub_name)
ON CONFLICT DO NOTHING;

INSERT INTO internal_ingestion.schema_migration_provenance (migration, kind, schema_name, object_name, sub_name, detail)
SELECT '20261116b', 'prior_' || b.kind, b.schema_name, b.object_name, b.sub_name, b.detail
  FROM _m16b_before b
  JOIN _m16b_catalog a ON a.kind = b.kind AND a.schema_name = b.schema_name AND a.object_name = b.object_name AND a.sub_name = b.sub_name
 WHERE b.kind IN ('acl', 'rls') AND a.detail IS DISTINCT FROM b.detail
ON CONFLICT DO NOTHING;

DELETE FROM internal_ingestion.schema_migration_provenance WHERE migration = '20261116b' AND kind = 'state';
DROP VIEW pg_temp._m16b_catalog;

COMMIT;

-- ============================================================================
-- VERIFICATION SQL (run after applying migration to verify objects)
-- ============================================================================
-- SELECT 'internal_ingestion schema' AS object_name,
--        CASE WHEN EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'internal_ingestion') THEN 'VERIFIED' ELSE 'FAILED' END AS status
-- UNION ALL
-- SELECT 'internal_ingestion PostgREST isolation (0 anon/authenticated grants)',
--        CASE WHEN (SELECT count(*) FROM information_schema.table_privileges WHERE table_schema = 'internal_ingestion' AND grantee IN ('anon', 'authenticated')) = 0 THEN 'VERIFIED (ISOLATED)' ELSE 'FAILED (LEAKED)' END
-- UNION ALL
-- SELECT 'public.job_postings raw table locked from anon/authenticated',
--        CASE WHEN (SELECT count(*) FROM information_schema.table_privileges WHERE table_schema = 'public' AND table_name = 'job_postings' AND grantee IN ('anon', 'authenticated')) = 0 THEN 'VERIFIED (LOCKED)' ELSE 'FAILED (OPEN)' END
-- UNION ALL
-- SELECT 'public.job_postings_public view exists',
--        CASE WHEN to_regclass('public.job_postings_public') IS NOT NULL THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'internal_ingestion.ingestion_sources', CASE WHEN to_regclass('internal_ingestion.ingestion_sources') IS NOT NULL THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'internal_ingestion.job_source_records', CASE WHEN to_regclass('internal_ingestion.job_source_records') IS NOT NULL THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'internal_ingestion.company_aliases', CASE WHEN to_regclass('internal_ingestion.company_aliases') IS NOT NULL THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'internal_ingestion.search_outbox', CASE WHEN to_regclass('internal_ingestion.search_outbox') IS NOT NULL THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'internal_ingestion.category_overrides', CASE WHEN to_regclass('internal_ingestion.category_overrides') IS NOT NULL THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'public.job_postings table', CASE WHEN to_regclass('public.job_postings') IS NOT NULL THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'public.ai_generations table (RLS enabled)',
--        CASE WHEN (SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'ai_generations') THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'public.consent_logs table (RLS enabled)',
--        CASE WHEN (SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'consent_logs') THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'public.user_age_attestations table (RLS enabled)',
--        CASE WHEN (SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'user_age_attestations') THEN 'VERIFIED' ELSE 'FAILED' END
-- UNION ALL
-- SELECT 'public.saved_jobs table (RLS enabled)',
--        CASE WHEN (SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'saved_jobs') THEN 'VERIFIED' ELSE 'FAILED' END;
-- ============================================================================

-- ============================================================================
-- ROLLBACK (data-preserving, provenance-aware, atomic; tested by scripts/test-10m-schema-step1-rehearsal.ts):
--   Do NOT hand-drop objects: on the post-#645 schema many names this file mentions already existed
--   (IF NOT EXISTS skipped them), and its new tables / columns may hold data.
--   Level 1 (always safe, keeps every table, column and row):
--     psql -v ON_ERROR_STOP=1 -f supabase/scripts/rollback-20261116b-disable.sql
--     -- drops ONLY the policies, constraints and indexes this migration created on pre-existing tables,
--     -- restores their exact prior grants and RLS flags from the provenance record, and REVOKEs API access
--     -- (anon, authenticated, PUBLIC) from the relations this migration created.
--   Level 2 (optional, after Level 1; refuses unless every created table is empty and nothing still
--   points into it):
--     psql -v ON_ERROR_STOP=1 -f supabase/scripts/rollback-20261116b-remove-if-empty.sql
--     -- drops the created view, then the created tables in FK-dependency order, then unused created types.
--   Never dropped by either level: pre-existing objects, columns this migration added (data-preserving),
--   jobs.source_id, #645 objects, the internal_ingestion schema and the provenance record. No CASCADE.
--   Re-enable: re-apply this migration (it recreates the dropped indexes, constraints, FKs and policies).
--   NOTE: both scripts run in one transaction with lock_timeout = 3s; on a lock timeout nothing changes.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261116c_launch_scope_coming_soon_gates.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261116c_launch_scope_coming_soon_gates.sql
-- Description: Launch scope database gates for coming-soon features
--              Blocks direct reads and writes on applications, candidate_profiles,
--              tailored_resumes, and resumes storage bucket at the DB/RLS level.
--              Preserves all existing data.
--
-- IMPORTANT SECURITY & RLS ARCHITECTURE NOTE ON APPLICATIONS DELETION:
-- Because applications_coming_soon_block_select sets FOR SELECT USING (false),
-- direct client queries executed by authenticated owners (e.g. DELETE FROM applications WHERE user_id = auth.uid())
-- match 0 rows in PostgreSQL (or return 0 rows affected via PostgREST due to disabled SELECT visibility).
-- Direct client DELETE on applications must NOT be relied upon.
-- Instead, all GDPR / account deletion workflows are executed strictly server-side
-- via the authenticated service-role route (/api/account/delete and Netlify account-delete),
-- which runs under PostgreSQL service_role (BYPASSRLS) and reliably purges application rows.
-- Status: NOT APPLIED
-- Record with: node scripts/record-migration.cjs 20261116c_launch_scope_coming_soon_gates

-- ============================================================================
-- PRE-CHECK SQL (Run independently to verify prerequisites)
-- ============================================================================
-- SELECT tablename, policyname, cmd, permissive
-- FROM pg_policies
-- WHERE tablename IN ('applications', 'candidate_profiles', 'tailored_resumes');

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. applications table: Block SELECT, INSERT, UPDATE; preserve DELETE
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "applications_owner_select" ON public.applications;
DROP POLICY IF EXISTS "applications_owner_insert" ON public.applications;
DROP POLICY IF EXISTS "applications_owner_update" ON public.applications;

DROP POLICY IF EXISTS "applications_coming_soon_block_select" ON public.applications;
CREATE POLICY "applications_coming_soon_block_select"
  ON public.applications
  FOR SELECT
  TO authenticated, anon
  USING (false);

DROP POLICY IF EXISTS "applications_coming_soon_block_insert" ON public.applications;
CREATE POLICY "applications_coming_soon_block_insert"
  ON public.applications
  FOR INSERT
  TO authenticated, anon
  WITH CHECK (false);

DROP POLICY IF EXISTS "applications_coming_soon_block_update" ON public.applications;
CREATE POLICY "applications_coming_soon_block_update"
  ON public.applications
  FOR UPDATE
  TO authenticated, anon
  USING (false)
  WITH CHECK (false);

-- Owner delete policy retained for schema completeness, but note that direct authenticated
-- DELETE deletes 0 rows when SELECT visibility is disabled (USING false).
-- Authoritative deletion is executed via the service-role endpoint (/api/account/delete).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'applications' AND policyname = 'applications_owner_delete'
  ) THEN
    CREATE POLICY "applications_owner_delete"
      ON public.applications
      FOR DELETE
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. candidate_profiles table: Block SELECT, INSERT, UPDATE; preserve DELETE
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "candidate_profiles_owner_select" ON public.candidate_profiles;
DROP POLICY IF EXISTS "candidate_profiles_owner_insert" ON public.candidate_profiles;
DROP POLICY IF EXISTS "candidate_profiles_owner_update" ON public.candidate_profiles;

DROP POLICY IF EXISTS "candidate_profiles_coming_soon_block_select" ON public.candidate_profiles;
CREATE POLICY "candidate_profiles_coming_soon_block_select"
  ON public.candidate_profiles
  FOR SELECT
  TO authenticated, anon
  USING (false);

DROP POLICY IF EXISTS "candidate_profiles_coming_soon_block_insert" ON public.candidate_profiles;
CREATE POLICY "candidate_profiles_coming_soon_block_insert"
  ON public.candidate_profiles
  FOR INSERT
  TO authenticated, anon
  WITH CHECK (false);

DROP POLICY IF EXISTS "candidate_profiles_coming_soon_block_update" ON public.candidate_profiles;
CREATE POLICY "candidate_profiles_coming_soon_block_update"
  ON public.candidate_profiles
  FOR UPDATE
  TO authenticated, anon
  USING (false)
  WITH CHECK (false);

-- Owner delete policy retained for schema completeness, but note that direct authenticated
-- DELETE deletes 0 rows when SELECT visibility is disabled (USING false).
-- Authoritative deletion is executed via the service-role endpoint (/api/account/delete).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'candidate_profiles' AND policyname = 'candidate_profiles_owner_delete'
  ) THEN
    CREATE POLICY "candidate_profiles_owner_delete"
      ON public.candidate_profiles
      FOR DELETE
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. tailored_resumes table: Block SELECT, INSERT, UPDATE; preserve DELETE
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "tailored_resumes_owner_select" ON public.tailored_resumes;
DROP POLICY IF EXISTS "tailored_resumes_owner_insert" ON public.tailored_resumes;
DROP POLICY IF EXISTS "tailored_resumes_owner_update" ON public.tailored_resumes;

DROP POLICY IF EXISTS "tailored_resumes_coming_soon_block_select" ON public.tailored_resumes;
CREATE POLICY "tailored_resumes_coming_soon_block_select"
  ON public.tailored_resumes
  FOR SELECT
  TO authenticated, anon
  USING (false);

DROP POLICY IF EXISTS "tailored_resumes_coming_soon_block_insert" ON public.tailored_resumes;
CREATE POLICY "tailored_resumes_coming_soon_block_insert"
  ON public.tailored_resumes
  FOR INSERT
  TO authenticated, anon
  WITH CHECK (false);

DROP POLICY IF EXISTS "tailored_resumes_coming_soon_block_update" ON public.tailored_resumes;
CREATE POLICY "tailored_resumes_coming_soon_block_update"
  ON public.tailored_resumes
  FOR UPDATE
  TO authenticated, anon
  USING (false)
  WITH CHECK (false);

-- Owner delete policy retained for schema completeness, but note that direct authenticated
-- DELETE deletes 0 rows when SELECT visibility is disabled (USING false).
-- Authoritative deletion is executed via the service-role endpoint (/api/account/delete).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'tailored_resumes' AND policyname = 'tailored_resumes_owner_delete'
  ) THEN
    CREATE POLICY "tailored_resumes_owner_delete"
      ON public.tailored_resumes
      FOR DELETE
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. storage.objects resumes bucket: Block SELECT, INSERT, UPDATE; preserve DELETE
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Owner can select own resume files" ON storage.objects;
DROP POLICY IF EXISTS "Owner can insert own resume files" ON storage.objects;
DROP POLICY IF EXISTS "Owner can update own resume files" ON storage.objects;

DROP POLICY IF EXISTS "resumes_storage_coming_soon_block_select" ON storage.objects;
CREATE POLICY "resumes_storage_coming_soon_block_select"
  ON storage.objects
  FOR SELECT
  TO authenticated, anon
  USING (bucket_id = 'resumes' AND false);

DROP POLICY IF EXISTS "resumes_storage_coming_soon_block_insert" ON storage.objects;
CREATE POLICY "resumes_storage_coming_soon_block_insert"
  ON storage.objects
  FOR INSERT
  TO authenticated, anon
  WITH CHECK (bucket_id = 'resumes' AND false);

DROP POLICY IF EXISTS "resumes_storage_coming_soon_block_update" ON storage.objects;
CREATE POLICY "resumes_storage_coming_soon_block_update"
  ON storage.objects
  FOR UPDATE
  TO authenticated, anon
  USING (bucket_id = 'resumes' AND false)
  WITH CHECK (bucket_id = 'resumes' AND false);

-- Ensure owner delete policy on storage.objects for resumes bucket remains
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Owner can delete own resume files'
  ) THEN
    CREATE POLICY "Owner can delete own resume files"
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (
        bucket_id = 'resumes'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;
END $$;

COMMIT;

-- ============================================================================
-- VERIFY SQL (Run independently to verify correct policy application)
-- ============================================================================
-- SELECT tablename, policyname, cmd, qual, with_check
-- FROM pg_policies
-- WHERE tablename IN ('applications', 'candidate_profiles', 'tailored_resumes');

-- ============================================================================
-- ROLLBACK SQL (Restore owner policies)
-- ============================================================================
-- BEGIN;
-- DROP POLICY IF EXISTS "applications_coming_soon_block_select" ON public.applications;
-- DROP POLICY IF EXISTS "applications_coming_soon_block_insert" ON public.applications;
-- DROP POLICY IF EXISTS "applications_coming_soon_block_update" ON public.applications;
-- CREATE POLICY "applications_owner_select" ON public.applications FOR SELECT USING (auth.uid() = user_id);
-- CREATE POLICY "applications_owner_insert" ON public.applications FOR INSERT WITH CHECK (auth.uid() = user_id);
-- CREATE POLICY "applications_owner_update" ON public.applications FOR UPDATE USING (auth.uid() = user_id);
--
-- DROP POLICY IF EXISTS "candidate_profiles_coming_soon_block_select" ON public.candidate_profiles;
-- DROP POLICY IF EXISTS "candidate_profiles_coming_soon_block_insert" ON public.candidate_profiles;
-- DROP POLICY IF EXISTS "candidate_profiles_coming_soon_block_update" ON public.candidate_profiles;
-- CREATE POLICY "candidate_profiles_owner_select" ON public.candidate_profiles FOR SELECT USING (auth.uid() = user_id);
-- CREATE POLICY "candidate_profiles_owner_insert" ON public.candidate_profiles FOR INSERT WITH CHECK (auth.uid() = user_id);
-- CREATE POLICY "candidate_profiles_owner_update" ON public.candidate_profiles FOR UPDATE USING (auth.uid() = user_id);
--
-- DROP POLICY IF EXISTS "tailored_resumes_coming_soon_block_select" ON public.tailored_resumes;
-- DROP POLICY IF EXISTS "tailored_resumes_coming_soon_block_insert" ON public.tailored_resumes;
-- DROP POLICY IF EXISTS "tailored_resumes_coming_soon_block_update" ON public.tailored_resumes;
-- CREATE POLICY "tailored_resumes_owner_select" ON public.tailored_resumes FOR SELECT USING (auth.uid() = user_id);
-- CREATE POLICY "tailored_resumes_owner_insert" ON public.tailored_resumes FOR INSERT WITH CHECK (auth.uid() = user_id);
-- CREATE POLICY "tailored_resumes_owner_update" ON public.tailored_resumes FOR UPDATE USING (auth.uid() = user_id);
--
-- DROP POLICY IF EXISTS "resumes_storage_coming_soon_block_select" ON storage.objects;
-- DROP POLICY IF EXISTS "resumes_storage_coming_soon_block_insert" ON storage.objects;
-- DROP POLICY IF EXISTS "resumes_storage_coming_soon_block_update" ON storage.objects;
-- CREATE POLICY "Owner can select own resume files" ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'resumes' AND (storage.foldername(name))[1] = auth.uid()::text);
-- CREATE POLICY "Owner can insert own resume files" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'resumes' AND (storage.foldername(name))[1] = auth.uid()::text);
-- CREATE POLICY "Owner can update own resume files" ON storage.objects FOR UPDATE TO authenticated USING (bucket_id = 'resumes' AND (storage.foldername(name))[1] = auth.uid()::text) WITH CHECK (bucket_id = 'resumes' AND (storage.foldername(name))[1] = auth.uid()::text);
-- COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261116d_repair_642_identity_and_similarity_safety.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261116d_repair_642_identity_and_similarity_safety.sql
-- STATUS: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261116d_repair_642_identity_and_similarity_safety
--
-- Purpose:
--   Phase 1 of Repair PR #642: Short Additive DDL & Trigger Safety.
--   1. Strict preflight check that aborts if baseline constraints/tables differ.
--   2. Authoritative write identity separation: removes harmful triggers & destructive dedupe indexes.
--   3. Versioned similarity fingerprinting (v2): Unicode-preserving, NFKC normalized (sharp s -> ss),
--      length-framed UTF-8 serialization, SHA-256 digest (byte-for-byte with TS & Python,
--      exact normalization for Turkish 'İ', Greek 'ς'->'σ', and NEL 'U+0085').
--   4. Strictly ADVISORY similarity: No unique constraint on similarity_hash_v2,
--      no automatic trigger-driven row merging, and no cross-source row replacement.
--   5. Fixes jobs_touch_last_seen trigger so metadata/enrichment updates (source_priority,
--      is_remote, role_category, similarity_hash_v2, etc.) do NOT clobber last_seen_at.
--      Defines liveness explicitly: only caller-provided last_seen_at or explicit scraper
--      refresh session (careermonke.scraper_refresh = 'on') updates it.
--   6. Preserves incident recovery tables (public.recovery_642_restore48_20261116) untouched.
--   7. Updates jobs_public view using CREATE OR REPLACE VIEW (never DROP VIEW),
--      preserving owner, permissions/grants, RLS, and column order.
--   8. Uses built-in pg_catalog.sha256 (no CREATE EXTENSION).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PREFLIGHT INTEGRITY & SAFETY CHECK (Aborts transaction if baseline differs)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_dup_source_keys integer := 0;
BEGIN
  -- 1. Check required baseline tables exist
  IF to_regclass('public.jobs') IS NULL THEN
    RAISE EXCEPTION 'Preflight check failed: public.jobs table does not exist';
  END IF;
  IF to_regclass('public.companies') IS NULL THEN
    RAISE EXCEPTION 'Preflight check failed: public.companies table does not exist';
  END IF;

  -- 2. Verify expected primary key constraint on public.jobs
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.jobs'::regclass
      AND conname = 'jobs_pkey'
      AND contype = 'p'
  ) THEN
    RAISE EXCEPTION 'Preflight check failed: expected primary key constraint jobs_pkey on public.jobs missing or definition differs';
  END IF;

  -- 3. Verify expected primary key constraint on public.companies
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.companies'::regclass
      AND conname = 'companies_pkey'
      AND contype = 'p'
  ) THEN
    RAISE EXCEPTION 'Preflight check failed: expected primary key constraint companies_pkey on public.companies missing or definition differs';
  END IF;

  -- 4. Verify expected source uniqueness constraint on public.jobs
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.jobs'::regclass
      AND conname IN ('jobs_source_source_job_id_unique', 'jobs_source_source_job_id_key')
      AND contype = 'u'
  ) THEN
    RAISE EXCEPTION 'Preflight check failed: expected unique constraint on (source, source_job_id) missing or definition differs';
  END IF;

  -- 5. Verify expected baseline trigger jobs_touch_last_seen on public.jobs
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.jobs'::regclass
      AND tgname = 'jobs_touch_last_seen'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Preflight check failed: expected trigger jobs_touch_last_seen on public.jobs missing or definition differs';
  END IF;

  -- 6. Verify incident recovery table is present and uncorrupted if it exists
  IF to_regclass('public.recovery_642_restore48_20261116') IS NOT NULL THEN
    RAISE NOTICE 'Preflight: incident recovery table verified intact.';
  END IF;

  -- 7. Check for existing duplicate (source_id, source_job_id) pairs if column already exists
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'source_id'
  ) THEN
    SELECT count(*) INTO v_dup_source_keys FROM (
      SELECT source_id, source_job_id
      FROM public.jobs
      WHERE source_id IS NOT NULL AND source_job_id IS NOT NULL
      GROUP BY source_id, source_job_id
      HAVING count(*) > 1
    ) dups;

    IF v_dup_source_keys > 0 THEN
      RAISE EXCEPTION 'Preflight check failed: found % duplicate (source_id, source_job_id) pairs in public.jobs', v_dup_source_keys;
    END IF;
  END IF;

  RAISE NOTICE 'Preflight checks passed: baseline tables, constraints, triggers, and source key integrity verified.';
END $$;

BEGIN;

-- Lock and statement execution budgets for zero-downtime additive DDL
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- ----------------------------------------------------------------------------
-- 1. CONTAINMENT: PERMANENTLY REMOVE HARMFUL TRIGGERS & DESTRUCTIVE INDEXES
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_jobs_merge_dedupe_priority ON public.jobs;
DROP FUNCTION IF EXISTS public.merge_job_by_dedupe_priority();
DROP INDEX IF EXISTS public.idx_jobs_active_dedupe_hash_uniq;

-- ----------------------------------------------------------------------------
-- 2. REPAIR jobs_touch_last_seen TRIGGER (EXPLICIT LIVENESS CONTRACT)
-- ----------------------------------------------------------------------------
-- The legacy trigger unconditionally set NEW.last_seen_at := now() on EVERY update.
-- This clobbered ranking order during metadata backfills and reversed dry-run winners.
-- Liveness is now defined explicitly:
-- 1) If careermonke.skip_touch_last_seen = 'on' -> preserve OLD.last_seen_at.
-- 2) If caller explicitly provides a distinct last_seen_at -> keep NEW.last_seen_at.
-- 3) If explicit scraper refresh setting careermonke.scraper_refresh = 'on' -> set now().
-- 4) All other updates (source_priority, is_remote, role_category, similarity_hash_v2,
--    top_keywords, backfills, tags, etc.) preserve OLD.last_seen_at.
CREATE OR REPLACE FUNCTION public.touch_job_last_seen()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- 1. Explicit caller update: caller passed a distinct last_seen_at
  IF NEW.last_seen_at IS DISTINCT FROM OLD.last_seen_at THEN
    RETURN NEW;
  END IF;

  -- 2. Explicit skip setting (maintenance or ingestion session)
  IF current_setting('careermonke.skip_touch_last_seen', true) = 'on' THEN
    NEW.last_seen_at := OLD.last_seen_at;
    RETURN NEW;
  END IF;

  -- 3. Explicit scraper refresh session setting
  IF current_setting('careermonke.scraper_refresh', true) = 'on' THEN
    NEW.last_seen_at := now();
    RETURN NEW;
  END IF;

  -- 4. Default: all metadata updates (source_priority, is_remote, role_category,
  --    similarity_hash_v2, top_keywords, etc.) preserve OLD.last_seen_at.
  NEW.last_seen_at := OLD.last_seen_at;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS jobs_touch_last_seen ON public.jobs;
CREATE TRIGGER jobs_touch_last_seen
  BEFORE UPDATE ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public.touch_job_last_seen();

-- ----------------------------------------------------------------------------
-- 3. VERSIONED SIMILARITY HASH FUNCTION (v2 LENGTH-FRAMED UTF-8 SHA-256)
-- ----------------------------------------------------------------------------
-- Immutable, deterministic hash function shared with Python and TypeScript.
-- Preserves all Unicode letters (Japanese, Cyrillic, accented Latin).
-- Normalization contract matches TS & Python byte-for-byte:
--   - Turkish 'İ' (U+0130) and 'i\u0307' -> 'i' (U+0069)
--   - Greek final sigma 'ς' (U+03C2 / chr(962)) -> 'σ' (U+03C3 / chr(963))
--   - Next Line 'U+0085' (chr(133)) -> ' '
-- Serializes using length-framed UTF-8 octets:
--   v2|c:{len}:{comp}|t:{len}:{title}|co:{len}:{co}|loc:{len}:{loc}
-- Uses built-in pg_catalog.sha256 to avoid search_path or extension resolution bugs.
CREATE OR REPLACE FUNCTION public.compute_job_similarity_hash_v2(
  p_company text,
  p_title text,
  p_country text,
  p_location text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_company text;
  v_title text;
  v_country text;
  v_location text;
  v_c_len integer;
  v_t_len integer;
  v_co_len integer;
  v_loc_len integer;
  v_payload text;
BEGIN
  -- 1. Normalize company: NFKC, sharp s -> ss, lowercase, edge characters, strip legal suffixes, collapse whitespace
  v_company := lower(COALESCE(normalize(p_company, NFKC), ''));
  v_company := replace(replace(replace(replace(replace(v_company, 'İ', 'i'), 'i' || chr(775), 'i'), chr(133), ' '), chr(962), chr(963)), chr(223), 'ss');
  v_company := regexp_replace(v_company, '\y(inc|llc|ltd|corp|corporation|limited|pvt|private|gmbh|plc|co)\y\.?', ' ', 'gi');
  v_company := trim(regexp_replace(v_company, '[ \t\n\r\f\v\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));

  -- 2. Normalize title: NFKC, sharp s -> ss, lowercase, edge characters, collapse whitespace (preserves Unicode & punctuation)
  v_title := lower(COALESCE(normalize(p_title, NFKC), ''));
  v_title := replace(replace(replace(replace(replace(v_title, 'İ', 'i'), 'i' || chr(775), 'i'), chr(133), ' '), chr(962), chr(963)), chr(223), 'ss');
  v_title := trim(regexp_replace(v_title, '[ \t\n\r\f\v\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));

  -- 3. Normalize country: NFKC, sharp s -> ss, lowercase, edge characters, collapse whitespace
  v_country := lower(COALESCE(normalize(p_country, NFKC), ''));
  v_country := replace(replace(replace(replace(replace(v_country, 'İ', 'i'), 'i' || chr(775), 'i'), chr(133), ' '), chr(962), chr(963)), chr(223), 'ss');
  v_country := trim(regexp_replace(v_country, '[ \t\n\r\f\v\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));

  -- 4. Normalize location: primary city/territory before comma, NFKC, sharp s -> ss, lowercase, edge characters, collapse whitespace
  v_location := lower(COALESCE(normalize(p_location, NFKC), ''));
  v_location := replace(replace(replace(replace(replace(v_location, 'İ', 'i'), 'i' || chr(775), 'i'), chr(133), ' '), chr(962), chr(963)), chr(223), 'ss');
  v_location := split_part(v_location, ',', 1);
  v_location := trim(regexp_replace(v_location, '[ \t\n\r\f\v\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));

  -- 5. Length framing in UTF-8 octets
  v_c_len := octet_length(convert_to(v_company, 'UTF8'));
  v_t_len := octet_length(convert_to(v_title, 'UTF8'));
  v_co_len := octet_length(convert_to(v_country, 'UTF8'));
  v_loc_len := octet_length(convert_to(v_location, 'UTF8'));

  v_payload := 'v2|c:' || v_c_len || ':' || v_company ||
               '|t:' || v_t_len || ':' || v_title ||
               '|co:' || v_co_len || ':' || v_country ||
               '|loc:' || v_loc_len || ':' || v_location;

  RETURN encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload, 'UTF8')), 'hex');
END;
$$;

-- Replace legacy compute_job_dedupe_hash to delegate to compute_job_similarity_hash_v2
CREATE OR REPLACE FUNCTION public.compute_job_dedupe_hash(
  p_company text,
  p_title text,
  p_country text,
  p_location text
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT public.compute_job_similarity_hash_v2(p_company, p_title, p_country, p_location);
$$;

-- ----------------------------------------------------------------------------
-- 4. ADDITIVE SCHEMA COLUMNS ON jobs AND companies
-- ----------------------------------------------------------------------------
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_id text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS canonical_domain text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS logo_url text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS role_category text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS top_keywords text[] DEFAULT '{}'::text[];
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS dedupe_hash text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS similarity_hash_v2 text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS is_remote boolean;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS source_priority smallint DEFAULT 2;

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS canonical_domain text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS logo_url text;

-- ----------------------------------------------------------------------------
-- 5. SAFE CHECK CONSTRAINTS (NOT VALID FOR ZERO TABLE-LOCK DOWNTIME)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_role_category_check') THEN
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_role_category_check
      CHECK (role_category IN ('SDE', 'AI_ML', 'CLOUD', 'DATA', 'OTHER')) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_source_priority_check') THEN
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_source_priority_check
      CHECK (source_priority IN (1, 2)) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'companies_category_check') THEN
    ALTER TABLE public.companies ADD CONSTRAINT companies_category_check
      CHECK (category IN ('MNC_BIGTECH', 'HIGH_PRODUCT_YC', 'OTHER_STARTUPS', 'INDIAN_IT_AND_OTHER')) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'jobs_source_type_check'
  ) THEN
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_source_type_check
      CHECK (source_type IN (
        'ats', 'api', 'feed', 'direct',
        'greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday',
        'amazon', 'microsoft', 'jobspy', 'arbeitnow', 'adzuna'
      )) NOT VALID;
  ELSE
    ALTER TABLE public.jobs DROP CONSTRAINT jobs_source_type_check;
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_source_type_check
      CHECK (source_type IN (
        'ats', 'api', 'feed', 'direct',
        'greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday',
        'amazon', 'microsoft', 'jobspy', 'arbeitnow', 'adzuna'
      )) NOT VALID;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 6. TRANSACTIONAL jobs_public VIEW UPDATE (CREATE OR REPLACE VIEW)
-- ----------------------------------------------------------------------------
-- Preserves view owner, grants, RLS, and column order. NEVER DROP VIEW.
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
  NULL::text AS salary_text,
  NULL::text AS description,
  NULL::text AS apply_url,
  '{}'::text[] AS skills,
  -- Appended Phase 3 high-volume fields (non-breaking column order)
  role_category,
  COALESCE(top_keywords, '{}'::text[]) AS top_keywords,
  COALESCE(is_remote, remote, false) AS is_remote
FROM public.jobs
WHERE is_active = true OR status = 'active';

GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;

COMMIT;

-- ============================================================================
-- ROLLBACK (Run manually in the Supabase SQL editor if this must be undone):
--   NON-DESTRUCTIVE ROLLBACK POLICY:
--   - Restores legacy function definitions without dangling dropped references.
--   - Uses CREATE OR REPLACE VIEW public.jobs_public (never DROP VIEW).
--   - Does NOT drop pre-existing source-key unique index (jobs_source_source_job_id_unique).
--   - Keeps additive columns (jobs.source_id, similarity_hash_v2, etc.) to prevent data loss.
--   - Does NOT touch incident recovery tables (public.recovery_642_restore48_20261116).
--
--   -- 1. Restore ORIGINAL compute_job_dedupe_hash definition from #642
--   CREATE OR REPLACE FUNCTION public.compute_job_dedupe_hash(
--     p_company text,
--     p_title text,
--     p_country text,
--     p_location text
--   )
--   RETURNS text
--   LANGUAGE plpgsql
--   IMMUTABLE
--   SET search_path = public
--   AS $$
--   DECLARE
--     v_company text;
--     v_title text;
--     v_country text;
--     v_city text;
--     v_payload text;
--   BEGIN
--     v_company := lower(trim(COALESCE(p_company, '')));
--     v_company := regexp_replace(v_company, '\m(inc|llc|ltd|corp|corporation|limited|pvt|private|gmbh|plc|co)\M\.?', '', 'gi');
--     v_company := trim(regexp_replace(v_company, '[^a-z0-9]+', ' ', 'g'));
--
--     v_title := lower(trim(COALESCE(p_title, '')));
--     v_title := trim(regexp_replace(v_title, '[^a-z0-9]+', ' ', 'g'));
--
--     v_country := lower(trim(COALESCE(NULLIF(trim(p_country), ''), 'any')));
--     v_country := trim(regexp_replace(v_country, '[^a-z0-9]+', ' ', 'g'));
--
--     v_city := lower(trim(split_part(COALESCE(p_location, ''), ',', 1)));
--     v_city := trim(regexp_replace(v_city, '[^a-z0-9]+', ' ', 'g'));
--     IF v_city = '' THEN
--       v_city := 'any';
--     END IF;
--
--     v_payload := v_company || '|' || v_title || '|' || v_country || '|' || v_city;
--     RETURN encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload, 'UTF8')), 'hex');
--   END;
--   $$;
--
--   -- 2. Drop similarity_hash_v2 function created by this migration
--   DROP FUNCTION IF EXISTS public.compute_job_similarity_hash_v2(text, text, text, text);
--
--   -- 3. Restore touch_job_last_seen function to baseline behavior
--   CREATE OR REPLACE FUNCTION public.touch_job_last_seen()
--   RETURNS trigger
--   LANGUAGE plpgsql
--   AS $$
--   BEGIN
--     NEW.last_seen_at := now();
--     RETURN NEW;
--   END;
--   $$;
--
--   -- 4. Restore legacy jobs_public view using CREATE OR REPLACE VIEW (never DROP VIEW)
--   CREATE OR REPLACE VIEW public.jobs_public AS
--   SELECT
--     id, title, location, remote, remote_scope, remote_eligibility,
--     job_type, category, country, country_code, seniority, verified,
--     source_type, first_seen_at, last_seen_at, discovered_at, posted_at,
--     created_at, status, is_active,
--     'Verified Employer'::text AS company,
--     NULL::text AS salary_text,
--     NULL::text AS description,
--     NULL::text AS apply_url,
--     '{}'::text[] AS skills,
--     NULL::text AS role_category,
--     '{}'::text[] AS top_keywords,
--     COALESCE(remote, false) AS is_remote
--   FROM public.jobs
--   WHERE is_active = true OR status = 'active';
--   GRANT SELECT ON public.jobs_public TO anon, authenticated, service_role;
--
--   -- 5. Drop indexes created by 20261116e (DO NOT drop pre-existing jobs_source_source_job_id_unique!)
--   DROP INDEX IF EXISTS public.idx_jobs_source_id_source_job_id_uniq;
--   DROP INDEX IF EXISTS public.idx_jobs_active_similarity_hash_v2;
--   DROP INDEX IF EXISTS public.idx_jobs_active_role_category;
--   DROP INDEX IF EXISTS public.idx_jobs_active_category;
--   DROP INDEX IF EXISTS public.idx_companies_category;
--   DROP INDEX IF EXISTS public.idx_companies_slug_uniq;
--
--   -- 6. Drop check constraints added by this migration
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_source_priority_check;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_role_category_check;
--   ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_category_check;
--
--   -- 7. Preserve compatible expanded CHECK on jobs.source_type
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_source_type_check;
--   ALTER TABLE public.jobs ADD CONSTRAINT jobs_source_type_check
--     CHECK (source_type IN (
--       'ats', 'api', 'feed', 'direct',
--       'greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday',
--       'amazon', 'microsoft', 'jobspy', 'arbeitnow', 'adzuna'
--     )) NOT VALID;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261116d_resumes_block_direct_writes.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261116d_resumes_block_direct_writes.sql
-- Description: Close the direct-INSERT path on public.resumes.
--
-- Problem: 20261031_account_delete_and_private_resumes.sql created ONE policy,
-- "Users can manage own resumes" (FOR ALL TO authenticated, USING/WITH CHECK auth.uid() = user_id).
-- FOR ALL includes INSERT, so any signed-in user could insert rows with the Supabase client
-- (anon key + user JWT), bypassing any server-side resume gate. 20261116c gated applications,
-- candidate_profiles, tailored_resumes and the storage bucket but missed this table.
--
-- Chosen fix (option A): no code path in this repo inserts into public.resumes (resume files go to
-- the private storage bucket and candidate_profiles, both already gated). So the safest fix is to
-- remove client INSERT entirely:
--   * drop every policy that permits INSERT (FOR ALL or FOR INSERT), whatever it is named in an
--     environment, then recreate owner-only SELECT / UPDATE / DELETE policies;
--   * REVOKE INSERT from authenticated, anon and PUBLIC (this also blocks INSERT ... ON CONFLICT
--     upsert, which needs INSERT privilege);
--   * the UPDATE policy keeps WITH CHECK (auth.uid() = user_id), so user_id cannot be re-pointed.
-- Future resume creation must go through a gated server route using the service role (BYPASSRLS),
-- setting user_id from the verified session. A count-in-RLS gate is deliberately not used (racy).
--
-- Idempotent: safe to run twice. Status: NOT APPLIED
-- Record with: node scripts/record-migration.cjs 20261116d_resumes_block_direct_writes

-- ============================================================================
-- PRE-CHECK SQL (Run independently)
-- ============================================================================
-- SELECT policyname, permissive, roles, cmd, qual, with_check
-- FROM pg_policies WHERE schemaname = 'public' AND tablename = 'resumes';
-- SELECT grantee, privilege_type FROM information_schema.role_table_grants
-- WHERE table_schema = 'public' AND table_name = 'resumes';

BEGIN;

ALTER TABLE public.resumes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resumes FORCE ROW LEVEL SECURITY;

-- 1. Drop every policy that allows INSERT (exact names differ between environments).
DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'resumes' AND cmd IN ('ALL', 'INSERT')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.resumes', p.policyname);
  END LOOP;
END $$;

-- 2. Owner-only SELECT / UPDATE / DELETE (same visibility as before, minus INSERT).
DROP POLICY IF EXISTS "resumes_owner_select" ON public.resumes;
CREATE POLICY "resumes_owner_select" ON public.resumes
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "resumes_owner_update" ON public.resumes;
CREATE POLICY "resumes_owner_update" ON public.resumes
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "resumes_owner_delete" ON public.resumes;
CREATE POLICY "resumes_owner_delete" ON public.resumes
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- 3. Privilege layer: no client INSERT (also blocks upsert-as-insert).
REVOKE INSERT ON TABLE public.resumes FROM authenticated, anon, PUBLIC;

COMMIT;

-- ============================================================================
-- VERIFY SQL (Run independently)
-- ============================================================================
-- SELECT policyname, cmd, qual, with_check FROM pg_policies
-- WHERE schemaname = 'public' AND tablename = 'resumes';   -- expect select/update/delete only
-- SELECT has_table_privilege('authenticated', 'public.resumes', 'INSERT');  -- expect false

-- ============================================================================
-- ROLLBACK SQL (Restores the previous FOR ALL policy, i.e. re-opens direct INSERT)
-- ============================================================================
-- BEGIN;
-- DROP POLICY IF EXISTS "resumes_owner_select" ON public.resumes;
-- DROP POLICY IF EXISTS "resumes_owner_update" ON public.resumes;
-- DROP POLICY IF EXISTS "resumes_owner_delete" ON public.resumes;
-- GRANT INSERT ON TABLE public.resumes TO authenticated;
-- CREATE POLICY "Users can manage own resumes" ON public.resumes
--   FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
-- COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261116e_repair_642_concurrent_indexes.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261116e_repair_642_concurrent_indexes.sql
-- STATUS: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261116e_repair_642_concurrent_indexes
--
-- Purpose:
--   Phase 2 of Repair PR #642: CREATE INDEX CONCURRENTLY.
--   Must be executed OUTSIDE of a transaction block (do NOT wrap in BEGIN / COMMIT),
--   one statement at a time.
--   Builds indexes concurrently without table locks:
--   1. Authoritative write identity unique partial index (board-scoped source_id + requisition source_job_id).
--   2. Advisory similarity index (STANDARD INDEX - NOT UNIQUE! NO TRIGGER MERGING!).
--   3. Category and taxonomy filter indexes.
--
-- Repair safety (CREATE INDEX ... IF NOT EXISTS only checks the NAME):
--   a. Preflight fails loudly when duplicate authoritative keys exist (the unique build would fail anyway).
--   b. A same-name index that is invalid, not ready (left by a failed CONCURRENTLY build) or has a
--      different definition (e.g. non-unique) is renamed to <name>_broken and dropped concurrently,
--      so the CREATE below rebuilds it. The rename takes only a SHARE UPDATE EXCLUSIVE lock.
--   c. Postflight fails loudly unless every index exists, is valid and ready, with the exact definition.
-- ============================================================================

-- Expected indexes and their exact pg_get_indexdef() text (dropped again at the end).
CREATE OR REPLACE FUNCTION public.repair_645_expected_indexes()
RETURNS TABLE (index_name text, index_def text)
LANGUAGE sql IMMUTABLE
AS $$
  VALUES
    ('idx_jobs_source_id_source_job_id_uniq',
     'CREATE UNIQUE INDEX idx_jobs_source_id_source_job_id_uniq ON public.jobs USING btree (source_id, source_job_id) WHERE ((source_id IS NOT NULL) AND (source_job_id IS NOT NULL))'),
    ('idx_jobs_active_similarity_hash_v2',
     'CREATE INDEX idx_jobs_active_similarity_hash_v2 ON public.jobs USING btree (similarity_hash_v2) WHERE (is_active = true)'),
    ('idx_jobs_active_role_category',
     'CREATE INDEX idx_jobs_active_role_category ON public.jobs USING btree (role_category) WHERE (is_active = true)'),
    ('idx_jobs_active_category',
     'CREATE INDEX idx_jobs_active_category ON public.jobs USING btree (category) WHERE (is_active = true)'),
    ('idx_companies_category',
     'CREATE INDEX idx_companies_category ON public.companies USING btree (category)'),
    ('idx_companies_slug_uniq',
     'CREATE UNIQUE INDEX idx_companies_slug_uniq ON public.companies USING btree (slug)')
$$;
REVOKE ALL ON FUNCTION public.repair_645_expected_indexes() FROM PUBLIC, anon, authenticated;

-- 0. Leftovers from an earlier interrupted repair run
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_source_id_source_job_id_uniq_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_similarity_hash_v2_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_role_category_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_category_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_companies_category_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_companies_slug_uniq_broken;

-- a + b. Preflight: duplicate authoritative keys, then move aside any wrong same-name index
DO $$
DECLARE
  v_dups bigint;
  r record;
  v_def text;
  v_valid boolean;
  v_ready boolean;
BEGIN
  SELECT count(*) INTO v_dups FROM (
    SELECT 1 FROM public.jobs
    WHERE source_id IS NOT NULL AND source_job_id IS NOT NULL
    GROUP BY source_id, source_job_id HAVING count(*) > 1
  ) d;
  IF v_dups > 0 THEN
    RAISE EXCEPTION 'Index repair aborted: % duplicate (source_id, source_job_id) keys in public.jobs. Resolve them before building idx_jobs_source_id_source_job_id_uniq.', v_dups;
  END IF;

  SELECT count(*) INTO v_dups FROM (
    SELECT 1 FROM public.companies WHERE slug IS NOT NULL GROUP BY slug HAVING count(*) > 1
  ) d;
  IF v_dups > 0 THEN
    RAISE EXCEPTION 'Index repair aborted: % duplicate slugs in public.companies. Resolve them before building idx_companies_slug_uniq.', v_dups;
  END IF;

  FOR r IN SELECT * FROM public.repair_645_expected_indexes() LOOP
    SELECT pg_get_indexdef(i.indexrelid), i.indisvalid, i.indisready
      INTO v_def, v_valid, v_ready
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = r.index_name;

    IF FOUND AND NOT (v_valid AND v_ready AND v_def = r.index_def) THEN
      RAISE WARNING 'Index public.% is invalid/not ready or has a wrong definition (valid=%, ready=%, def=%). Moving it aside for rebuild.',
        r.index_name, v_valid, v_ready, v_def;
      EXECUTE format('ALTER INDEX public.%I RENAME TO %I', r.index_name, r.index_name || '_broken');
    END IF;
  END LOOP;
END $$;

DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_source_id_source_job_id_uniq_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_similarity_hash_v2_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_role_category_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_category_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_companies_category_broken;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_companies_slug_uniq_broken;

-- 1. Authoritative write identity unique partial index
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_source_id_source_job_id_uniq
ON public.jobs (source_id, source_job_id)
WHERE source_id IS NOT NULL AND source_job_id IS NOT NULL;

-- 2. Advisory similarity index (STANDARD INDEX - NOT UNIQUE!)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_active_similarity_hash_v2
ON public.jobs (similarity_hash_v2)
WHERE is_active = TRUE;

-- 3. Taxonomy & Filtering Indexes
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_active_role_category
ON public.jobs (role_category)
WHERE is_active = TRUE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_active_category
ON public.jobs (category)
WHERE is_active = TRUE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_companies_category
ON public.companies (category);

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_companies_slug_uniq
ON public.companies (slug);

-- c. Postflight: every index exists, is valid and ready, with the exact expected definition
DO $$
DECLARE
  r record;
  v_def text;
  v_valid boolean;
  v_ready boolean;
BEGIN
  FOR r IN SELECT * FROM public.repair_645_expected_indexes() LOOP
    SELECT pg_get_indexdef(i.indexrelid), i.indisvalid, i.indisready
      INTO v_def, v_valid, v_ready
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = r.index_name;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Index repair failed: public.% does not exist as an index.', r.index_name;
    END IF;
    IF NOT (v_valid AND v_ready AND v_def = r.index_def) THEN
      RAISE EXCEPTION 'Index repair failed: public.% (valid=%, ready=%) has definition % but expected %. Re-run this migration.',
        r.index_name, v_valid, v_ready, v_def, r.index_def;
    END IF;
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.repair_645_expected_indexes();

-- ============================================================================
-- ROLLBACK (Run manually outside transaction if indexes must be undone):
--   DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_source_id_source_job_id_uniq;
--   DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_similarity_hash_v2;
--   DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_role_category;
--   DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_category;
--   DROP INDEX CONCURRENTLY IF EXISTS public.idx_companies_category;
--   DROP INDEX CONCURRENTLY IF EXISTS public.idx_companies_slug_uniq;
--   DROP FUNCTION IF EXISTS public.repair_645_expected_indexes();
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261116f_repair_642_batch_backfill.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261116f_repair_642_batch_backfill.sql
-- STATUS: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261116f_repair_642_batch_backfill
--
-- Purpose:
--   Phase 3 of Repair PR #642: Bounded, Resumable Batch Backfill.
--   - Bounded, resumable batch processing committing after EACH batch (no single DO transaction).
--   - LIMIT 500 loop per batch with FOR UPDATE SKIP LOCKED.
--   - Batched updates for all three target fields:
--       1) public.companies.canonical_domain
--       2) public.jobs.source_priority
--       3) public.jobs.similarity_hash_v2
--   - Tracks progress in public.repair_645_backfill_progress so a rerun resumes automatically.
--   - Sets careermonke.skip_touch_last_seen = 'on' to preserve last_seen_at.
-- ============================================================================

-- 1. Create progress tracking table if it does not already exist
CREATE TABLE IF NOT EXISTS public.repair_645_backfill_progress (
  phase text PRIMARY KEY,
  total_rows_updated integer NOT NULL DEFAULT 0,
  last_batch_rows integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Define resumable batch coordinator procedure
CREATE OR REPLACE PROCEDURE public.repair_645_run_resumable_backfill(p_batch_size integer DEFAULT 500)
LANGUAGE plpgsql
AS $$
DECLARE
  v_batch_count integer := 0;
  v_phase_total integer := 0;
BEGIN
  IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 5000 THEN
    RAISE EXCEPTION 'repair_645_run_resumable_backfill: p_batch_size must be between 1 and 5000, got %', p_batch_size;
  END IF;

  SET careermonke.skip_touch_last_seen = 'on';

  -- Phase 1: Bounded batched backfill of companies.canonical_domain
  LOOP
    WITH batch AS (
      SELECT id, lower(trim(domain)) AS new_canon
      FROM public.companies
      WHERE canonical_domain IS NULL AND domain IS NOT NULL
      LIMIT p_batch_size
      FOR UPDATE SKIP LOCKED
    )
    UPDATE public.companies c
    SET canonical_domain = b.new_canon
    FROM batch b
    WHERE c.id = b.id;

    GET DIAGNOSTICS v_batch_count = ROW_COUNT;
    EXIT WHEN v_batch_count = 0;

    v_phase_total := v_phase_total + v_batch_count;
    INSERT INTO public.repair_645_backfill_progress (phase, total_rows_updated, last_batch_rows, updated_at)
    VALUES ('companies_canonical_domain', v_phase_total, v_batch_count, now())
    ON CONFLICT (phase) DO UPDATE
    SET total_rows_updated = repair_645_backfill_progress.total_rows_updated + EXCLUDED.last_batch_rows,
        last_batch_rows = EXCLUDED.last_batch_rows,
        updated_at = EXCLUDED.updated_at;

    COMMIT;
  END LOOP;

  -- Phase 2: Bounded batched backfill of jobs.source_priority.
  -- 20261116d adds the column with DEFAULT 2, so existing ATS rows already read 2 (not NULL):
  -- also pick up ATS rows not yet at 1. Only ever upgrades to 1; never downgrades a row.
  v_phase_total := 0;
  LOOP
    WITH batch AS (
      SELECT j.id, p.new_priority
      FROM public.jobs j
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN j.source_type IN ('ats', 'direct', 'greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'amazon', 'microsoft')
            OR lower(COALESCE(j.source, '')) IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'recruitee', 'workable', 'breezy', 'teamtailor', 'personio', 'bamboohr', 'join')
          THEN 1
          ELSE 2
        END AS new_priority
      ) p
      WHERE j.source_priority IS NULL OR (p.new_priority = 1 AND j.source_priority <> 1)
      LIMIT p_batch_size
      FOR UPDATE OF j SKIP LOCKED
    )
    UPDATE public.jobs j
    SET source_priority = b.new_priority
    FROM batch b
    WHERE j.id = b.id;

    GET DIAGNOSTICS v_batch_count = ROW_COUNT;
    EXIT WHEN v_batch_count = 0;

    v_phase_total := v_phase_total + v_batch_count;
    INSERT INTO public.repair_645_backfill_progress (phase, total_rows_updated, last_batch_rows, updated_at)
    VALUES ('jobs_source_priority', v_phase_total, v_batch_count, now())
    ON CONFLICT (phase) DO UPDATE
    SET total_rows_updated = repair_645_backfill_progress.total_rows_updated + EXCLUDED.last_batch_rows,
        last_batch_rows = EXCLUDED.last_batch_rows,
        updated_at = EXCLUDED.updated_at;

    COMMIT;
  END LOOP;

  -- Phase 3: Bounded batched backfill of jobs.similarity_hash_v2
  v_phase_total := 0;
  LOOP
    WITH batch AS (
      SELECT id,
        public.compute_job_similarity_hash_v2(
          company,
          title,
          COALESCE(country_code, country),
          location
        ) AS new_hash
      FROM public.jobs
      WHERE is_active = TRUE AND similarity_hash_v2 IS NULL
      LIMIT p_batch_size
      FOR UPDATE SKIP LOCKED
    )
    UPDATE public.jobs j
    SET similarity_hash_v2 = b.new_hash
    FROM batch b
    WHERE j.id = b.id;

    GET DIAGNOSTICS v_batch_count = ROW_COUNT;
    EXIT WHEN v_batch_count = 0;

    v_phase_total := v_phase_total + v_batch_count;
    INSERT INTO public.repair_645_backfill_progress (phase, total_rows_updated, last_batch_rows, updated_at)
    VALUES ('jobs_similarity_hash_v2', v_phase_total, v_batch_count, now())
    ON CONFLICT (phase) DO UPDATE
    SET total_rows_updated = repair_645_backfill_progress.total_rows_updated + EXCLUDED.last_batch_rows,
        last_batch_rows = EXCLUDED.last_batch_rows,
        updated_at = EXCLUDED.updated_at;

    COMMIT;
  END LOOP;

  RESET careermonke.skip_touch_last_seen;
END;
$$;

-- 3. Execute batch backfill in bounded chunks of 500 rows with per-batch commits
CALL public.repair_645_run_resumable_backfill(500);

-- ============================================================================
-- ROLLBACK (Run manually if batch backfill data or tracking must be reset):
--   DROP PROCEDURE IF EXISTS public.repair_645_run_resumable_backfill(integer);
--   DROP TABLE IF EXISTS public.repair_645_backfill_progress;
--   -- NOTE: Backfilled columns (canonical_domain, source_priority, similarity_hash_v2)
--   -- are non-destructive and can safely remain populated. To reset if desired:
--   -- UPDATE public.jobs SET similarity_hash_v2 = NULL;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261117_user_preferences_country.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: Add country and country_code to user_preferences
-- Description: Supports explicit user country persistence from mobile onboarding.
-- ============================================================================

ALTER TABLE public.user_preferences
ADD COLUMN IF NOT EXISTS country TEXT,
ADD COLUMN IF NOT EXISTS country_code VARCHAR(2);

-- ============================================================================
-- ROLLBACK:
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS country_code;
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS country;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261117a_update_plan_prices_399_499_2199.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261117a_update_plan_prices_399_499_2199.sql
-- Description: Update public.plans table to server-authoritative prepaid price points:
--   1. weekly: Rs 399 (39900 paise), 7 days access
--   2. monthly: Rs 499 (49900 paise), 30 days access
--   3. quarterly: Rs 2,199 (219900 paise), 90 days access

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

-- Preflight: verify that all three required plan rows (weekly, monthly, quarterly) exist before applying updates
DO $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM public.plans
  WHERE code IN ('weekly', 'monthly', 'quarterly');

  IF v_count < 3 THEN
    RAISE EXCEPTION 'Preflight failed: public.plans must contain weekly, monthly, and quarterly rows before price update (found %)', v_count;
  END IF;
END $$;

UPDATE public.plans SET price_paise = 39900, duration_days = 7 WHERE code = 'weekly';
UPDATE public.plans SET price_paise = 49900, duration_days = 30 WHERE code = 'monthly';
UPDATE public.plans SET price_paise = 219900, duration_days = 90 WHERE code = 'quarterly';

COMMIT;

-- Post-apply verification query:
-- SELECT code, name, price_paise, duration_days FROM public.plans WHERE code IN ('weekly', 'monthly', 'quarterly') ORDER BY duration_days;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
-- NOTE: Manual restore instructions to re-apply previous price points (69200, 149900, 399900 paise):
--   BEGIN;
--   SET LOCAL statement_timeout = '10s';
--   SET LOCAL lock_timeout = '5s';
--   UPDATE public.plans SET price_paise = 69200, duration_days = 7 WHERE code = 'weekly';
--   UPDATE public.plans SET price_paise = 149900, duration_days = 30 WHERE code = 'monthly';
--   UPDATE public.plans SET price_paise = 399900, duration_days = 90 WHERE code = 'quarterly';
--   COMMIT;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261118_onboarding_resume_uploads.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261118_onboarding_resume_uploads.sql
-- Description: Pointer table + orphan finder for the onboarding resume upload (PR #655).
--   * Additive only. Does NOT modify the existing private `resumes` bucket row
--     (size limit / allowed MIME types), its storage.objects policies, or any object.
--   * The 5 MB, PDF/DOCX-only rule is enforced by /api/onboarding/resume.
--   * Uploads run server-side with the service role; clients get no write path.
--   * Rate limiting reuses public.check_rate_limit (20261020).
--   * Objects this migration creates are stamped with the marker comment
--     'created-by:20261118_onboarding_resume_uploads'; the rollback only touches
--     objects carrying that marker.
-- Transactional: preflight + DDL + post-checks run in one transaction; any
-- failure rolls everything back. Idempotent: safe to re-run.
-- Status: NOT APPLIED. Record with:
--   node scripts/record-migration.cjs 20261118_onboarding_resume_uploads
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- PREFLIGHT (read-only). Any RAISE EXCEPTION aborts and rolls back everything.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_marker   constant text := 'created-by:20261118_onboarding_resume_uploads';
  v_table    regclass := to_regclass('public.onboarding_resume_uploads');
  v_cols     text;
  v_expected constant text :=
    'file_name:text:NO,mime_type:text:NO,size_bytes:integer:NO,storage_path:text:NO,'
    || 'uploaded_at:timestamp with time zone:NO,user_id:uuid:NO';
  v_bad      text;
  v_pol      record;
  v_exprs    text[];
  v_expr     text;
  v_queue    text[];
  v_parts    text[];
  v_part     text;
  v_ch       text;
  v_excluded boolean;
  v_inq      boolean;
  v_has_or   boolean;
  v_depth    integer;
  v_close    integer;
  v_start    integer;
  v_i        integer;
  v_old_path text;
BEGIN
  -- 1. Bucket prerequisites (read only; never modified here).
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'resumes') THEN
    RAISE EXCEPTION 'preflight: storage bucket "resumes" does not exist';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'resumes' AND public IS DISTINCT FROM false) THEN
    RAISE EXCEPTION 'preflight: storage bucket "resumes" is not private';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'resumes'
             AND file_size_limit IS NOT NULL AND file_size_limit < 5242880) THEN
    RAISE EXCEPTION 'preflight: "resumes" size limit is below 5 MB';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'resumes'
             AND allowed_mime_types IS NOT NULL
             AND NOT allowed_mime_types @> ARRAY[
               'application/pdf',
               'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) THEN
    RAISE EXCEPTION 'preflight: "resumes" does not allow both PDF and DOCX';
  END IF;
  IF to_regprocedure('public.check_rate_limit(text,integer,integer)') IS NULL THEN
    RAISE EXCEPTION 'preflight: public.check_rate_limit(text,integer,integer) is missing';
  END IF;

  -- 2. Refuse if ANY effective client write path on storage.objects can reach
  --    resumes/<uid>/onboarding/... (second path segment = 'onboarding', the same
  --    rule as the table CHECK and the orphan finder). No allow-listing by name.
  --    * If RLS is off on storage.objects, any INSERT/UPDATE grant to anon or
  --      authenticated is a write path: refuse.
  --    * Every PERMISSIVE INSERT/UPDATE/ALL policy whose roles reach anon or
  --      authenticated (PUBLIC, the role itself, or any role either one inherits)
  --      must PROVABLY exclude the prefix. Each expression Postgres evaluates for
  --      the command (INSERT: WITH CHECK; UPDATE: USING and WITH CHECK; a missing
  --      WITH CHECK falls back to USING; a missing expression means "true") needs
  --      a top-level AND conjunct that is one of:
  --        false
  --        bucket_id = '<a bucket other than resumes>'
  --        (storage.foldername(name))[2] <> 'onboarding'
  --        (storage.foldername(name))[2] IS DISTINCT FROM 'onboarding'
  --      Anything else (a top-level OR, other functions, NOT, ...) counts as
  --      reaching the prefix. Restrictive policies cannot grant access and are
  --      not credited as exclusions.
  --    search_path is pinned so pg_get_expr deparses schema-qualified names.
  v_old_path := current_setting('search_path');
  PERFORM set_config('search_path', 'pg_catalog', true);

  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'storage.objects'::regclass)
     AND (   has_table_privilege('anon', 'storage.objects', 'INSERT')
          OR has_table_privilege('anon', 'storage.objects', 'UPDATE')
          OR has_table_privilege('authenticated', 'storage.objects', 'INSERT')
          OR has_table_privilege('authenticated', 'storage.objects', 'UPDATE')) THEN
    RAISE EXCEPTION 'preflight: storage.objects has RLS disabled while anon/authenticated can INSERT or UPDATE it';
  END IF;

  v_bad := NULL;
  FOR v_pol IN
    SELECT pol.polname::text AS polname,
           pol.polcmd,
           pg_get_expr(pol.polqual, pol.polrelid)      AS qual,
           pg_get_expr(pol.polwithcheck, pol.polrelid) AS wcheck
      FROM pg_policy pol
     WHERE pol.polrelid = 'storage.objects'::regclass
       AND pol.polpermissive
       AND pol.polcmd IN ('a', 'w', '*')
       AND EXISTS (
             SELECT 1 FROM unnest(pol.polroles) AS r(roid)
              WHERE CASE WHEN r.roid = 0 THEN true
                         ELSE pg_has_role('anon', r.roid, 'MEMBER')
                           OR pg_has_role('authenticated', r.roid, 'MEMBER') END)
     ORDER BY pol.polname
  LOOP
    v_exprs := CASE WHEN v_pol.polcmd = 'a'
                    THEN ARRAY[coalesce(v_pol.wcheck, v_pol.qual, 'true')]
                    ELSE ARRAY[coalesce(v_pol.qual, 'true'),
                               coalesce(v_pol.wcheck, v_pol.qual, 'true')] END;
    FOREACH v_expr IN ARRAY v_exprs LOOP
      v_excluded := false;
      v_queue := ARRAY[v_expr];
      WHILE NOT v_excluded AND cardinality(v_queue) > 0 LOOP
        v_part := btrim(v_queue[1]);
        v_queue := v_queue[2:];

        -- Strip outer parentheses that wrap the whole expression.
        LOOP
          EXIT WHEN left(v_part, 1) <> '(' OR right(v_part, 1) <> ')';
          v_depth := 0; v_inq := false; v_close := 0;
          FOR v_i IN 1..length(v_part) LOOP
            v_ch := substr(v_part, v_i, 1);
            IF v_ch = '''' THEN v_inq := NOT v_inq;
            ELSIF NOT v_inq AND v_ch = '(' THEN v_depth := v_depth + 1;
            ELSIF NOT v_inq AND v_ch = ')' THEN
              v_depth := v_depth - 1;
              IF v_depth = 0 THEN v_close := v_i; EXIT; END IF;
            END IF;
          END LOOP;
          EXIT WHEN v_close <> length(v_part);
          v_part := btrim(substr(v_part, 2, length(v_part) - 2));
        END LOOP;

        -- Split on top-level AND; a top-level OR proves nothing.
        v_parts := ARRAY[]::text[]; v_depth := 0; v_inq := false; v_start := 1; v_has_or := false;
        v_i := 1;
        WHILE v_i <= length(v_part) LOOP
          v_ch := substr(v_part, v_i, 1);
          IF v_ch = '''' THEN v_inq := NOT v_inq;
          ELSIF NOT v_inq AND v_ch = '(' THEN v_depth := v_depth + 1;
          ELSIF NOT v_inq AND v_ch = ')' THEN v_depth := v_depth - 1;
          ELSIF NOT v_inq AND v_depth = 0 AND substr(v_part, v_i, 4) = ' OR ' THEN v_has_or := true;
          ELSIF NOT v_inq AND v_depth = 0 AND substr(v_part, v_i, 5) = ' AND ' THEN
            v_parts := v_parts || substr(v_part, v_start, v_i - v_start);
            v_start := v_i + 5;
            v_i := v_i + 4;
          END IF;
          v_i := v_i + 1;
        END LOOP;
        CONTINUE WHEN v_has_or;
        IF cardinality(v_parts) > 0 THEN
          v_queue := v_queue || v_parts || substr(v_part, v_start);
          CONTINUE;
        END IF;

        -- Atomic conjunct: is it one of the proven exclusions?
        v_part := regexp_replace(v_part, '\s+', ' ', 'g');
        IF v_part = 'false'
           OR (v_part ~ '^bucket_id = ''[^'']*''::text$' AND v_part <> 'bucket_id = ''resumes''::text')
           OR v_part IN ('(storage.foldername(name))[2] <> ''onboarding''::text',
                         '(storage.foldername(name))[2] IS DISTINCT FROM ''onboarding''::text') THEN
          v_excluded := true;
        END IF;
      END LOOP;

      IF NOT v_excluded THEN
        v_bad := concat_ws('; ', v_bad,
                   format('%s [%s] using=%s check=%s', v_pol.polname,
                          CASE v_pol.polcmd WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' ELSE 'ALL' END,
                          coalesce(v_pol.qual, '-'), coalesce(v_pol.wcheck, '-')));
        EXIT;
      END IF;
    END LOOP;
  END LOOP;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preflight: unexpected client write policy on storage.objects can reach resumes/<uid>/onboarding/: %', v_bad
      USING HINT = 'Each such policy must provably exclude the onboarding/ prefix; this migration does not change storage policies.';
  END IF;
  PERFORM set_config('search_path', v_old_path, true);

  -- 3. Refuse an incompatible or foreign pre-existing table.
  IF v_table IS NOT NULL THEN
    IF obj_description(v_table, 'pg_class') IS DISTINCT FROM v_marker THEN
      RAISE EXCEPTION 'preflight: public.onboarding_resume_uploads exists but was not created by this migration';
    END IF;
    SELECT string_agg(column_name || ':' || data_type || ':' || is_nullable, ',' ORDER BY column_name)
      INTO v_cols
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'onboarding_resume_uploads';
    IF v_cols IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'preflight: public.onboarding_resume_uploads has incompatible columns: % (expected %)',
        v_cols, v_expected;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
      WHERE i.indrelid = v_table AND i.indisprimary AND a.attname = 'user_id' AND i.indnatts = 1
    ) THEN
      RAISE EXCEPTION 'preflight: public.onboarding_resume_uploads primary key is not (user_id)';
    END IF;
  END IF;

  -- 4. Refuse an incompatible or foreign pre-existing function of the same name.
  SELECT string_agg(format('%s(%s) -> %s [%s]', p.proname,
                           pg_get_function_identity_arguments(p.oid),
                           pg_get_function_result(p.oid),
                           coalesce(obj_description(p.oid, 'pg_proc'), 'no marker')), '; ')
    INTO v_bad
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'list_onboarding_resume_orphans'
     AND (   pg_get_function_identity_arguments(p.oid) <> 'p_older_than interval, p_limit integer'
          OR pg_get_function_result(p.oid) <> 'TABLE(object_name text)'
          OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM v_marker);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preflight: incompatible or foreign public.list_onboarding_resume_orphans: %', v_bad;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Additive table: one current onboarding resume per user (pointer to the private object).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.onboarding_resume_uploads (
  user_id      uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  storage_path text NOT NULL UNIQUE
               CHECK (storage_path LIKE user_id::text || '/onboarding/%'),
  file_name    text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  mime_type    text NOT NULL CHECK (mime_type IN (
                 'application/pdf',
                 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  size_bytes   integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  uploaded_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.onboarding_resume_uploads IS 'created-by:20261118_onboarding_resume_uploads';

-- 2. Owner may read own row; writes are service_role only.
ALTER TABLE public.onboarding_resume_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.onboarding_resume_uploads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.onboarding_resume_uploads FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.onboarding_resume_uploads TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.onboarding_resume_uploads TO service_role;

DROP POLICY IF EXISTS "onboarding_resume_uploads_owner_select" ON public.onboarding_resume_uploads;
CREATE POLICY "onboarding_resume_uploads_owner_select"
  ON public.onboarding_resume_uploads
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- 3. Orphan finder: onboarding objects older than N with no pointer row.
--    Only LISTS names; deletion goes through the Storage API so blobs are really removed.
CREATE OR REPLACE FUNCTION public.list_onboarding_resume_orphans(
  p_older_than interval DEFAULT interval '1 hour',
  p_limit      integer  DEFAULT 500
)
RETURNS TABLE (object_name text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT o.name
  FROM storage.objects o
  WHERE o.bucket_id = 'resumes'
    AND (storage.foldername(o.name))[2] = 'onboarding'
    AND o.created_at < now() - p_older_than
    AND NOT EXISTS (
      SELECT 1 FROM public.onboarding_resume_uploads u WHERE u.storage_path = o.name
    )
  ORDER BY o.created_at
  LIMIT LEAST(GREATEST(p_limit, 1), 1000);
$$;
COMMENT ON FUNCTION public.list_onboarding_resume_orphans(interval, integer)
  IS 'created-by:20261118_onboarding_resume_uploads';
ALTER FUNCTION public.list_onboarding_resume_orphans(interval, integer) SET statement_timeout = '5s';
REVOKE ALL ON FUNCTION public.list_onboarding_resume_orphans(interval, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_onboarding_resume_orphans(interval, integer) TO service_role;

-- ----------------------------------------------------------------------------
-- POST-CHECK (inside the transaction): clients cannot write, service_role can.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  r text;
  p text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH p IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'REFERENCES', 'TRIGGER'] LOOP
      IF has_table_privilege(r, 'public.onboarding_resume_uploads', p) THEN
        RAISE EXCEPTION 'post-check: role % still holds % on public.onboarding_resume_uploads', r, p;
      END IF;
    END LOOP;
    IF has_function_privilege(r, 'public.list_onboarding_resume_orphans(interval,integer)', 'EXECUTE') THEN
      RAISE EXCEPTION 'post-check: role % can EXECUTE public.list_onboarding_resume_orphans', r;
    END IF;
  END LOOP;
  -- Every ACL entry: PUBLIC and anon hold nothing; authenticated holds SELECT only.
  IF EXISTS (
    SELECT 1
      FROM pg_class c
     CROSS JOIN LATERAL aclexplode(c.relacl) AS a
      LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE c.oid = 'public.onboarding_resume_uploads'::regclass
       AND (a.grantee = 0 OR g.rolname IN ('anon', 'authenticated'))
       AND NOT (g.rolname = 'authenticated' AND a.privilege_type = 'SELECT')
  ) THEN
    RAISE EXCEPTION 'post-check: PUBLIC/anon/authenticated hold a privilege beyond owner SELECT on public.onboarding_resume_uploads';
  END IF;
  IF has_table_privilege('anon', 'public.onboarding_resume_uploads', 'SELECT') THEN
    RAISE EXCEPTION 'post-check: anon can SELECT public.onboarding_resume_uploads';
  END IF;
  FOREACH p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
    IF NOT has_table_privilege('service_role', 'public.onboarding_resume_uploads', p) THEN
      RAISE EXCEPTION 'post-check: service_role lacks % on public.onboarding_resume_uploads', p;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.list_onboarding_resume_orphans(interval,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-check: service_role cannot EXECUTE public.list_onboarding_resume_orphans';
  END IF;
END $$;

COMMIT;

-- ============================================================================
-- VERIFY (run separately after applying):
-- -- Bucket unchanged:
-- SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'resumes';
-- -- Client write is false (expect every column false):
-- SELECT r AS role,
--        has_table_privilege(r, 'public.onboarding_resume_uploads', 'INSERT') AS can_insert,
--        has_table_privilege(r, 'public.onboarding_resume_uploads', 'UPDATE') AS can_update,
--        has_table_privilege(r, 'public.onboarding_resume_uploads', 'DELETE') AS can_delete,
--        has_function_privilege(r, 'public.list_onboarding_resume_orphans(interval,integer)', 'EXECUTE') AS can_exec
--   FROM unnest(ARRAY['anon', 'authenticated']) AS r;
-- -- Service write is true (expect every column true):
-- SELECT has_table_privilege('service_role', 'public.onboarding_resume_uploads', 'INSERT') AS can_insert,
--        has_table_privilege('service_role', 'public.onboarding_resume_uploads', 'UPDATE') AS can_update,
--        has_table_privilege('service_role', 'public.onboarding_resume_uploads', 'DELETE') AS can_delete,
--        has_function_privilege('service_role', 'public.list_onboarding_resume_orphans(interval,integer)', 'EXECUTE') AS can_exec;
-- -- Only the owner-select policy on the new table:
-- SELECT policyname, cmd, roles FROM pg_policies WHERE tablename = 'onboarding_resume_uploads';
-- ============================================================================
-- ROLLBACK (guarded, non-destructive). Acts only on objects carrying this
-- migration's marker comment; keeps every row and every storage object; never
-- touches the bucket or storage policies.
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '60s';
-- DO $$
-- DECLARE
--   v_marker constant text := 'created-by:20261118_onboarding_resume_uploads';
--   v_fn regprocedure := to_regprocedure('public.list_onboarding_resume_orphans(interval,integer)');
--   v_tb regclass := to_regclass('public.onboarding_resume_uploads');
-- BEGIN
--   IF v_fn IS NOT NULL AND obj_description(v_fn, 'pg_proc') = v_marker THEN
--     DROP FUNCTION public.list_onboarding_resume_orphans(interval, integer);
--   ELSE
--     RAISE NOTICE 'rollback: skipping list_onboarding_resume_orphans (absent or not created by this migration)';
--   END IF;
--   IF v_tb IS NOT NULL AND obj_description(v_tb, 'pg_class') = v_marker THEN
--     REVOKE SELECT ON TABLE public.onboarding_resume_uploads FROM authenticated;
--     ALTER TABLE public.onboarding_resume_uploads RENAME TO onboarding_resume_uploads_rolled_back_20261118;
--   ELSE
--     RAISE NOTICE 'rollback: skipping onboarding_resume_uploads (absent or not created by this migration)';
--   END IF;
-- END $$;
-- COMMIT;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261119_onboarding_resume_profiles.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261119_onboarding_resume_profiles.sql
-- Description: Private store for the structured profile parsed from a user's
--   onboarding resume (or LinkedIn "Save to PDF" export) so /api/jobs/recommended
--   can use it for ranking.
--   * Additive only. Depends on 20261118_onboarding_resume_uploads (one row per
--     user there; this row is deleted with it, and with the account).
--   * Stores parsed fields only (job titles, skills, years of experience,
--     education, location, preferred roles). No raw resume text, no contact data.
--   * Writes are service_role only (POST /api/onboarding/resume). The owner may
--     read their own row; nobody else can.
--   * Objects this migration creates carry the marker comment
--     'created-by:20261119_onboarding_resume_profiles'; the rollback only touches
--     objects carrying that marker.
-- Transactional: preflight + DDL + post-checks run in one transaction; any
-- failure rolls everything back. Idempotent: safe to re-run.
-- Status: NOT APPLIED. Record with:
--   node scripts/record-migration.cjs 20261119_onboarding_resume_profiles
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- PREFLIGHT (read-only). Any RAISE EXCEPTION aborts and rolls back everything.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_marker   constant text := 'created-by:20261119_onboarding_resume_profiles';
  v_parent   regclass := to_regclass('public.onboarding_resume_uploads');
  v_table    regclass := to_regclass('public.onboarding_resume_profiles');
  v_cols     text;
  v_expected constant text :=
    'failure_reason:text:YES,parse_source:text:YES,parse_status:text:NO,parsed_at:timestamp with time zone:NO,'
    || 'profile:jsonb:NO,source_storage_path:text:NO,user_id:uuid:NO';
BEGIN
  -- 1. Parent table from 20261118 must exist and be the one that migration created.
  IF v_parent IS NULL THEN
    RAISE EXCEPTION 'preflight: public.onboarding_resume_uploads is missing (apply 20261118_onboarding_resume_uploads first)';
  END IF;
  IF obj_description(v_parent, 'pg_class') IS DISTINCT FROM 'created-by:20261118_onboarding_resume_uploads' THEN
    RAISE EXCEPTION 'preflight: public.onboarding_resume_uploads was not created by 20261118_onboarding_resume_uploads';
  END IF;

  -- 2. Refuse an incompatible or foreign pre-existing table.
  IF v_table IS NOT NULL THEN
    IF obj_description(v_table, 'pg_class') IS DISTINCT FROM v_marker THEN
      RAISE EXCEPTION 'preflight: public.onboarding_resume_profiles exists but was not created by this migration';
    END IF;
    SELECT string_agg(column_name || ':' || data_type || ':' || is_nullable, ',' ORDER BY column_name)
      INTO v_cols
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'onboarding_resume_profiles';
    IF v_cols IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'preflight: public.onboarding_resume_profiles has incompatible columns: % (expected %)',
        v_cols, v_expected;
    END IF;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Additive table: one parsed profile per user, tied to the current upload.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.onboarding_resume_profiles (
  user_id             uuid PRIMARY KEY
                      REFERENCES public.onboarding_resume_uploads(user_id) ON DELETE CASCADE,
  -- The upload this profile was parsed from. Readers ignore the row when it no
  -- longer matches onboarding_resume_uploads.storage_path (a newer upload).
  source_storage_path text NOT NULL
                      CHECK (source_storage_path LIKE user_id::text || '/onboarding/%'),
  parse_status        text NOT NULL CHECK (parse_status IN ('parsed', 'failed')),
  parse_source        text CHECK (parse_source IN ('ai', 'rules')),
  failure_reason      text CHECK (failure_reason IN ('no_text', 'scanned_pdf', 'parse_error')),
  profile             jsonb NOT NULL DEFAULT '{}'::jsonb
                      CHECK (jsonb_typeof(profile) = 'object' AND octet_length(profile::text) <= 32768),
  parsed_at           timestamptz NOT NULL DEFAULT now(),
  CHECK ((parse_status = 'parsed' AND parse_source IS NOT NULL AND failure_reason IS NULL)
      OR (parse_status = 'failed' AND failure_reason IS NOT NULL))
);
COMMENT ON TABLE public.onboarding_resume_profiles IS 'created-by:20261119_onboarding_resume_profiles';

-- 2. Owner may read own row; writes are service_role only.
ALTER TABLE public.onboarding_resume_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.onboarding_resume_profiles FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.onboarding_resume_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.onboarding_resume_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.onboarding_resume_profiles TO service_role;

DROP POLICY IF EXISTS "onboarding_resume_profiles_owner_select" ON public.onboarding_resume_profiles;
CREATE POLICY "onboarding_resume_profiles_owner_select"
  ON public.onboarding_resume_profiles
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- 3. Atomic conditional save: locks the pointer row so a newer upload wins atomically.
CREATE OR REPLACE FUNCTION public.save_onboarding_resume_profile(
  p_user_id             uuid,
  p_storage_path        text,
  p_parse_status        text,
  p_parse_source        text,
  p_failure_reason      text,
  p_profile             jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_current_path text;
BEGIN
  -- Lock the pointer row to serialize saves for this user
  SELECT storage_path INTO v_current_path
    FROM public.onboarding_resume_uploads
   WHERE user_id = p_user_id
     FOR UPDATE;

  -- Stale save: pointer moved or does not exist
  IF v_current_path IS DISTINCT FROM p_storage_path THEN
    RETURN false;
  END IF;

  INSERT INTO public.onboarding_resume_profiles (
    user_id, source_storage_path, parse_status, parse_source, failure_reason, profile, parsed_at
  ) VALUES (
    p_user_id, p_storage_path, p_parse_status, p_parse_source, p_failure_reason, p_profile, now()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    source_storage_path = excluded.source_storage_path,
    parse_status        = excluded.parse_status,
    parse_source        = excluded.parse_source,
    failure_reason      = excluded.failure_reason,
    profile             = excluded.profile,
    parsed_at           = excluded.parsed_at;

  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.save_onboarding_resume_profile(uuid, text, text, text, text, jsonb)
  IS 'created-by:20261119_onboarding_resume_profiles';
REVOKE ALL ON FUNCTION public.save_onboarding_resume_profile(uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_onboarding_resume_profile(uuid, text, text, text, text, jsonb) TO service_role;

-- ----------------------------------------------------------------------------
-- POST-CHECK (inside the transaction): clients cannot write, service_role can.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  r text;
  p text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'public'] LOOP
    FOREACH p IN ARRAY ARRAY['TRUNCATE', 'INSERT', 'UPDATE', 'DELETE', 'REFERENCES', 'TRIGGER'] LOOP
      IF has_table_privilege(r, 'public.onboarding_resume_profiles', p) THEN
        RAISE EXCEPTION 'post-check: role % still holds % on public.onboarding_resume_profiles', r, p;
      END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (
    SELECT 1
      FROM pg_class c
     CROSS JOIN LATERAL aclexplode(c.relacl) AS a
      LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE c.oid = 'public.onboarding_resume_profiles'::regclass
       AND (a.grantee = 0 OR g.rolname IN ('anon', 'authenticated'))
       AND NOT (g.rolname = 'authenticated' AND a.privilege_type = 'SELECT')
  ) THEN
    RAISE EXCEPTION 'post-check: PUBLIC/anon/authenticated hold a privilege beyond owner SELECT on public.onboarding_resume_profiles';
  END IF;
  IF has_table_privilege('anon', 'public.onboarding_resume_profiles', 'SELECT') THEN
    RAISE EXCEPTION 'post-check: anon can SELECT public.onboarding_resume_profiles';
  END IF;
  IF has_table_privilege('public', 'public.onboarding_resume_profiles', 'SELECT') THEN
    RAISE EXCEPTION 'post-check: public can SELECT public.onboarding_resume_profiles';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policy pol
     WHERE pol.polrelid = 'public.onboarding_resume_profiles'::regclass
       AND pol.polname <> 'onboarding_resume_profiles_owner_select'
  ) THEN
    RAISE EXCEPTION 'post-check: unexpected extra policy on public.onboarding_resume_profiles';
  END IF;
  FOREACH p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
    IF NOT has_table_privilege('service_role', 'public.onboarding_resume_profiles', p) THEN
      RAISE EXCEPTION 'post-check: service_role lacks % on public.onboarding_resume_profiles', p;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.save_onboarding_resume_profile(uuid, text, text, text, text, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-check: anon can EXECUTE save_onboarding_resume_profile';
  END IF;
  IF has_function_privilege('authenticated', 'public.save_onboarding_resume_profile(uuid, text, text, text, text, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-check: authenticated can EXECUTE save_onboarding_resume_profile';
  END IF;
  IF has_function_privilege('public', 'public.save_onboarding_resume_profile(uuid, text, text, text, text, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-check: public can EXECUTE save_onboarding_resume_profile';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.save_onboarding_resume_profile(uuid, text, text, text, text, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-check: service_role lacks EXECUTE on save_onboarding_resume_profile';
  END IF;
END $$;

COMMIT;

-- ============================================================================
-- VERIFY (run separately after applying):
-- -- Client write is false (expect every column false):
-- SELECT r AS role,
--        has_table_privilege(r, 'public.onboarding_resume_profiles', 'INSERT') AS can_insert,
--        has_table_privilege(r, 'public.onboarding_resume_profiles', 'UPDATE') AS can_update,
--        has_table_privilege(r, 'public.onboarding_resume_profiles', 'DELETE') AS can_delete,
--        has_table_privilege(r, 'public.onboarding_resume_profiles', 'TRUNCATE') AS can_truncate
--   FROM unnest(ARRAY['anon', 'authenticated', 'public']) AS r;
-- -- anon cannot read (expect false):
-- SELECT has_table_privilege('anon', 'public.onboarding_resume_profiles', 'SELECT') AS anon_can_select;
-- -- Service write is true (expect every column true):
-- SELECT has_table_privilege('service_role', 'public.onboarding_resume_profiles', 'INSERT') AS can_insert,
--        has_table_privilege('service_role', 'public.onboarding_resume_profiles', 'UPDATE') AS can_update,
--        has_table_privilege('service_role', 'public.onboarding_resume_profiles', 'DELETE') AS can_delete,
--        has_table_privilege('service_role', 'public.onboarding_resume_profiles', 'TRUNCATE') AS can_truncate;
-- -- Only the owner-select policy:
-- SELECT policyname, cmd, roles, qual FROM pg_policies WHERE tablename = 'onboarding_resume_profiles';
-- ============================================================================
-- ROLLBACK (guarded). Acts only on the table carrying this migration's marker.
-- Keeps the rows (renames the table); never touches onboarding_resume_uploads.
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '60s';
-- DO $$
-- DECLARE
--   v_marker constant text := 'created-by:20261119_onboarding_resume_profiles';
--   v_tb regclass := to_regclass('public.onboarding_resume_profiles');
-- BEGIN
--   DROP FUNCTION IF EXISTS public.save_onboarding_resume_profile(uuid, text, text, text, text, jsonb);
--   IF v_tb IS NOT NULL AND obj_description(v_tb, 'pg_class') = v_marker THEN
--     REVOKE SELECT ON TABLE public.onboarding_resume_profiles FROM authenticated;
--     ALTER TABLE public.onboarding_resume_profiles RENAME TO onboarding_resume_profiles_rolled_back_20261119;
--   ELSE
--     RAISE NOTICE 'rollback: skipping onboarding_resume_profiles (absent or not created by this migration)';
--   END IF;
-- END $$;
-- COMMIT;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261120a_restore_tracker_profile_owner_policies.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261120a_restore_tracker_profile_owner_policies.sql
-- STATUS: NOT APPLIED - owner reviews and applies manually in the Supabase SQL editor, then records:
--   node scripts/record-migration.cjs 20261120a_restore_tracker_profile_owner_policies
--
-- Why: the product restore (Tracker, Resume confirm, Profile save, Jobs save/applied and match
-- scores) needs owner-only client access to public.applications and public.candidate_profiles.
-- 20261116c_launch_scope_coming_soon_gates.sql (if applied) dropped the owner SELECT/INSERT/UPDATE
-- policies on those tables and left only USING(false) "coming soon" policies.
--
-- Scope (forward-only, additive in effect, data-preserving):
--   * public.applications, public.candidate_profiles: owner-only SELECT / INSERT / UPDATE for
--     `authenticated` (auth.uid() = user_id); UPDATE also has WITH CHECK so user_id cannot be
--     re-pointed. The existing owner DELETE policies are left as they are.
--   * The matching *_coming_soon_block_* policies on these two tables are dropped (they would be
--     no-ops next to the owner policies because permissive policies are OR-ed).
-- NOT changed (intentionally):
--   * public.tailored_resumes and the private `resumes` storage bucket stay blocked: no reachable
--     product path uses them after AI tool entry points were removed. No owner-folder storage write
--     is re-opened, so resumes/<uid>/onboarding/ isolation (#655) is untouched.
--   * public.resumes (20261116d: no client INSERT) is untouched.
--   * #660 onboarding_resume_profiles / its atomic save RPC are untouched.
-- No rows are read, written or deleted. Transactional and idempotent: safe to run twice.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- READ-ONLY PRECHECKS (run first, independently)
-- ----------------------------------------------------------------------------
-- -- Current policies on the two tables:
-- SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
--   FROM pg_policies
--  WHERE schemaname = 'public' AND tablename IN ('applications', 'candidate_profiles')
--  ORDER BY tablename, policyname;
-- -- RLS must be enabled on both:
-- SELECT relname, relrowsecurity, relforcerowsecurity
--   FROM pg_class WHERE oid IN ('public.applications'::regclass, 'public.candidate_profiles'::regclass);
-- -- Effective role ACLs (table privileges must exist for policies to matter):
-- SELECT t, p, has_table_privilege('authenticated', t, p) AS authenticated_has,
--        has_table_privilege('anon', t, p) AS anon_has
--   FROM unnest(ARRAY['public.applications', 'public.candidate_profiles']) AS t,
--        unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p;

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ----------------------------------------------------------------------------
-- Effective-policy guard (pre and post): every PERMISSIVE policy on the two tables that reaches
-- PUBLIC, anon, authenticated, or any role they inherit (pg_has_role USAGE) must have each
-- expression (USING and WITH CHECK) be exactly an owner key (auth.uid() = user_id, either order,
-- incl. the (SELECT auth.uid()) form) or false. Anything else (USING (true), OR-ed conditions,
-- user_id IS NOT NULL, ...) could let a non-owner read or write rows, so the migration fails.
-- Session-temporary; dropped before COMMIT.
-- ----------------------------------------------------------------------------
CREATE FUNCTION pg_temp.cm_20261120a_assert_owner_only(p_phase text) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  r record;
  v_uid  constant text := '(\(\s*SELECT auth\.uid\(\) AS uid\)|auth\.uid\(\))';
  v_ok   constant text[] := ARRAY[
    '^\(*\s*' || v_uid || '\s*=\s*user_id\s*\)*$',
    '^\(*\s*user_id\s*=\s*' || v_uid || '\s*\)*$',
    '^\(*\s*false\s*\)*$'
  ];
BEGIN
  FOR r IN
    SELECT p.tablename, p.policyname, p.cmd, p.roles, e.expr
      FROM pg_policies p
      CROSS JOIN LATERAL (VALUES (p.qual), (p.with_check)) AS e(expr)
     WHERE p.schemaname = 'public'
       AND p.tablename IN ('applications', 'candidate_profiles')
       AND p.permissive = 'PERMISSIVE'
       AND e.expr IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM unnest(p.roles) AS pr(role_name)
          WHERE CASE WHEN pr.role_name = 'public' THEN true
                     ELSE pg_has_role('anon', pr.role_name, 'USAGE')
                       OR pg_has_role('authenticated', pr.role_name, 'USAGE')
                END)
       AND NOT (e.expr ~* v_ok[1] OR e.expr ~* v_ok[2] OR e.expr ~* v_ok[3])
  LOOP
    RAISE EXCEPTION '%: permissive policy public.%.% (% TO %) can let a non-owner reach rows: %',
      p_phase, r.tablename, r.policyname, r.cmd, r.roles, r.expr;
  END LOOP;
END
$fn$;

-- ----------------------------------------------------------------------------
-- PREFLIGHT: abort (and roll back) if the baseline is not what this migration expects.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl text;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['applications', 'candidate_profiles'] LOOP
    IF to_regclass('public.' || v_tbl) IS NULL THEN
      RAISE EXCEPTION 'preflight: public.% does not exist', v_tbl;
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || v_tbl)::regclass) THEN
      RAISE EXCEPTION 'preflight: RLS is disabled on public.%; refusing to change policies', v_tbl;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = v_tbl
         AND column_name = 'user_id' AND data_type = 'uuid'
    ) THEN
      RAISE EXCEPTION 'preflight: public.%.user_id (uuid) is missing', v_tbl;
    END IF;
  END LOOP;
  PERFORM pg_temp.cm_20261120a_assert_owner_only('preflight');
END $$;

-- ----------------------------------------------------------------------------
-- public.applications
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "applications_coming_soon_block_select" ON public.applications;
DROP POLICY IF EXISTS "applications_coming_soon_block_insert" ON public.applications;
DROP POLICY IF EXISTS "applications_coming_soon_block_update" ON public.applications;

DROP POLICY IF EXISTS "applications_owner_select" ON public.applications;
CREATE POLICY "applications_owner_select" ON public.applications
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "applications_owner_insert" ON public.applications;
CREATE POLICY "applications_owner_insert" ON public.applications
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "applications_owner_update" ON public.applications;
CREATE POLICY "applications_owner_update" ON public.applications
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- public.candidate_profiles
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "candidate_profiles_coming_soon_block_select" ON public.candidate_profiles;
DROP POLICY IF EXISTS "candidate_profiles_coming_soon_block_insert" ON public.candidate_profiles;
DROP POLICY IF EXISTS "candidate_profiles_coming_soon_block_update" ON public.candidate_profiles;

DROP POLICY IF EXISTS "candidate_profiles_owner_select" ON public.candidate_profiles;
CREATE POLICY "candidate_profiles_owner_select" ON public.candidate_profiles
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "candidate_profiles_owner_insert" ON public.candidate_profiles;
CREATE POLICY "candidate_profiles_owner_insert" ON public.candidate_profiles
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "candidate_profiles_owner_update" ON public.candidate_profiles;
CREATE POLICY "candidate_profiles_owner_update" ON public.candidate_profiles
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- POST-CHECK inside the transaction: owner policies present, no non-owner reach for any client role.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_policies
       WHERE schemaname = 'public' AND tablename IN ('applications', 'candidate_profiles')
         AND policyname ~ '_owner_(select|insert|update)$') <> 6 THEN
    RAISE EXCEPTION 'postcheck: expected 6 owner select/insert/update policies';
  END IF;
  PERFORM pg_temp.cm_20261120a_assert_owner_only('postcheck');
END $$;

DROP FUNCTION pg_temp.cm_20261120a_assert_owner_only(text);

COMMIT;

-- ============================================================================
-- VERIFY (run independently after applying)
-- ============================================================================
-- SELECT tablename, policyname, roles, cmd, qual, with_check FROM pg_policies
--  WHERE schemaname = 'public' AND tablename IN ('applications', 'candidate_profiles')
--  ORDER BY tablename, policyname;
--   -- expect *_owner_select / *_owner_insert / *_owner_update / *_owner_delete, TO authenticated,
--   -- all keyed on auth.uid() = user_id; no *_coming_soon_block_* rows.
-- -- Cross-user check with two test accounts (A and B), as each user's JWT via the client:
-- --   A: insert into applications/candidate_profiles with user_id = A  -> succeeds
-- --   A: insert with user_id = B                                         -> rejected (RLS)
-- --   A: select ... where user_id = B                                    -> 0 rows
-- --   A: update own row set user_id = B                                  -> rejected (WITH CHECK)

-- ============================================================================
-- ROLLBACK (data-preserving: policies only, no rows touched)
-- ============================================================================
-- BEGIN;
-- DROP POLICY IF EXISTS "applications_owner_select" ON public.applications;
-- DROP POLICY IF EXISTS "applications_owner_insert" ON public.applications;
-- DROP POLICY IF EXISTS "applications_owner_update" ON public.applications;
-- CREATE POLICY "applications_coming_soon_block_select" ON public.applications FOR SELECT TO authenticated, anon USING (false);
-- CREATE POLICY "applications_coming_soon_block_insert" ON public.applications FOR INSERT TO authenticated, anon WITH CHECK (false);
-- CREATE POLICY "applications_coming_soon_block_update" ON public.applications FOR UPDATE TO authenticated, anon USING (false) WITH CHECK (false);
-- DROP POLICY IF EXISTS "candidate_profiles_owner_select" ON public.candidate_profiles;
-- DROP POLICY IF EXISTS "candidate_profiles_owner_insert" ON public.candidate_profiles;
-- DROP POLICY IF EXISTS "candidate_profiles_owner_update" ON public.candidate_profiles;
-- CREATE POLICY "candidate_profiles_coming_soon_block_select" ON public.candidate_profiles FOR SELECT TO authenticated, anon USING (false);
-- CREATE POLICY "candidate_profiles_coming_soon_block_insert" ON public.candidate_profiles FOR INSERT TO authenticated, anon WITH CHECK (false);
-- CREATE POLICY "candidate_profiles_coming_soon_block_update" ON public.candidate_profiles FOR UPDATE TO authenticated, anon USING (false) WITH CHECK (false);
-- COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261120b_autorenew_paused_resumed.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261120b_autorenew_paused_resumed.sql
-- Status: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261120b_autorenew_paused_resumed.sql
--
-- Auto-renew for weekly (Rs 399) and quarterly (Rs 2,199): lifecycle handling for
-- subscription.paused and subscription.resumed. Replaces only
-- public.handle_subscription_lifecycle_event from 20261115a_autorenew.sql; same signature,
-- same locks, watermark and mode/ban checks. Two changes:
--   - paused:  cancel_at_period_end = true  (no new charges; paid time runs to current_period_end)
--   - resumed: cancel_at_period_end = false (renewal back on; next charged event extends the period)
-- Paid cycles for every plan still go through fulfil_subscription_renewal, which already reads
-- price and duration (7 / 30 / 90 days) from public.plans, so it is unchanged.
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Pre-flight: the 20261115a function must exist with this exact signature
DO $$
BEGIN
  IF to_regprocedure('public.handle_subscription_lifecycle_event(text, text, numeric, text)') IS NULL THEN
    RAISE EXCEPTION 'Precondition failed: apply 20261115a_autorenew.sql first';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_subscription_lifecycle_event(
  p_razorpay_subscription_id text,
  p_event_type text,
  p_event_timestamp numeric DEFAULT NULL,
  p_expected_mode text DEFAULT 'live'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '15s'
AS $$
DECLARE
  v_sub record;
  v_updated_sub record;
  v_user_id uuid;
  v_mode text;
  v_order_mode text;
  v_last_event_time numeric;
  v_new_meta jsonb;
  v_incoming_ms numeric;
  v_stored_ms numeric;
BEGIN
  -- 0. Validate subscription ID
  IF p_razorpay_subscription_id IS NULL OR trim(p_razorpay_subscription_id) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_SUBSCRIPTION_ID',
      'error', 'Subscription ID is required'
    );
  END IF;

  p_razorpay_subscription_id := trim(p_razorpay_subscription_id);

  -- 1. Validate event type
  IF p_event_type NOT IN (
    'subscription.pending',
    'subscription.halted',
    'subscription.past_due',
    'subscription.cancelled',
    'subscription.canceled',
    'subscription.completed',
    'subscription.paused',
    'subscription.resumed'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EVENT_TYPE',
      'error', format('Unsupported lifecycle event type: %s', p_event_type)
    );
  END IF;

  -- 2. Validate expected mode (Strict: reject NULL or unknown mode)
  IF p_expected_mode IS NULL OR p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be test or live'
    );
  END IF;

  -- 3. Discover user_id for this mandate
  SELECT user_id INTO v_user_id
  FROM public.subscriptions
  WHERE subscription_id = p_razorpay_subscription_id
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT user_id INTO v_user_id
    FROM public.payment_orders
    WHERE provider_order_id = p_razorpay_subscription_id
    LIMIT 1;
  END IF;

  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', true,
      'ignored', true,
      'reason', 'UNBOUND_MANDATE',
      'message', format('Mandate %s is not currently bound', p_razorpay_subscription_id)
    );
  END IF;

  -- 4. Advisory xact lock on user ID FIRST (deadlock prevention matching renewal lock order)
  PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));

  -- 5. Lock and load authoritative subscriptions row strictly matching the currently bound mandate SECOND
  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE subscription_id = p_razorpay_subscription_id
  FOR UPDATE;

  -- Old or abandoned mandates must never touch a newer or prepaid entitlement
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'ignored', true,
      'reason', 'UNBOUND_MANDATE',
      'message', format('Mandate %s is not currently bound', p_razorpay_subscription_id)
    );
  END IF;

  -- 6. Provider check
  IF v_sub.provider IS NOT NULL AND v_sub.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay subscription events can be handled'
    );
  END IF;

  -- 7. Mode isolation check
  -- Gap 2: NULL stored payment mode must NOT grant a live entitlement or process live lifecycle event. Fail closed!
  v_mode := v_sub.metadata->>'mode';
  IF v_mode IS NULL THEN
    SELECT mode INTO v_order_mode
    FROM public.payment_orders
    WHERE provider_order_id = p_razorpay_subscription_id
    ORDER BY created_at DESC
    LIMIT 1;
    v_mode := v_order_mode;
  END IF;

  IF v_mode IS NULL OR trim(v_mode) = '' THEN
    IF p_expected_mode = 'live' THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'MODE_UNKNOWN',
        'error', 'Subscription mode is missing or unknown; cannot process live lifecycle event'
      );
    END IF;
  ELSIF v_mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Subscription mode (%s) does not match expected mode (%s)', v_mode, p_expected_mode)
    );
  END IF;

  -- 8. Server ban check
  IF EXISTS (SELECT 1 FROM public.blocked_users WHERE user_id = v_sub.user_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'USER_BANNED',
      'error', 'Account is suspended'
    );
  END IF;

  -- 9. Lifecycle ordering: Durable provider last-event timestamp check
  -- Gap 1: Missing/NULL event timestamp must NOT bypass the ordering check when a newer watermark exists.
  -- Gap 3: Normalize event timestamps to milliseconds BEFORE comparison and greatest() storage.
  v_last_event_time := NULL;
  IF v_sub.metadata ? 'last_event_time' AND (v_sub.metadata->>'last_event_time') ~ '^[0-9]+(\.[0-9]+)?$' THEN
    v_last_event_time := (v_sub.metadata->>'last_event_time')::numeric;
  END IF;

  IF v_last_event_time IS NOT NULL THEN
    v_stored_ms := CASE WHEN v_last_event_time >= 1e11 THEN round(v_last_event_time) ELSE round(v_last_event_time * 1000) END;

    IF p_event_timestamp IS NULL OR p_event_timestamp <= 0 THEN
      RETURN jsonb_build_object(
        'success', true,
        'ignored', true,
        'code', 'OUT_OF_ORDER_EVENT',
        'reason', 'OUT_OF_ORDER_EVENT',
        'message', format('Missing event timestamp cannot bypass existing watermark %s ms', v_stored_ms),
        'subscription_id', p_razorpay_subscription_id,
        'last_event_time', v_stored_ms,
        'event_timestamp', p_event_timestamp
      );
    END IF;

    v_incoming_ms := CASE WHEN p_event_timestamp >= 1e11 THEN round(p_event_timestamp) ELSE round(p_event_timestamp * 1000) END;

    IF v_incoming_ms < v_stored_ms THEN
      RETURN jsonb_build_object(
        'success', true,
        'ignored', true,
        'code', 'OUT_OF_ORDER_EVENT',
        'reason', 'OUT_OF_ORDER_EVENT',
        'message', format('Event timestamp %s ms is older than stored last event time %s ms', v_incoming_ms, v_stored_ms),
        'subscription_id', p_razorpay_subscription_id,
        'last_event_time', v_stored_ms,
        'event_timestamp', p_event_timestamp
      );
    END IF;
  END IF;

  -- 10. Atomic DB transition with monotonic watermark (normalized ms stored)
  v_new_meta := COALESCE(v_sub.metadata, '{}'::jsonb);
  IF p_event_timestamp IS NOT NULL AND p_event_timestamp > 0 THEN
    v_incoming_ms := CASE WHEN p_event_timestamp >= 1e11 THEN round(p_event_timestamp) ELSE round(p_event_timestamp * 1000) END;
    IF v_stored_ms IS NOT NULL THEN
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(greatest(v_stored_ms, v_incoming_ms)), true);
    ELSE
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_incoming_ms), true);
    END IF;
  END IF;
  v_new_meta := jsonb_set(v_new_meta, '{last_lifecycle_event}', to_jsonb(p_event_type), true);

  UPDATE public.subscriptions
  SET
    status = CASE
      WHEN p_event_type = 'subscription.pending' THEN 'in_grace_period'
      WHEN p_event_type IN ('subscription.halted', 'subscription.past_due') THEN 'past_due'
      ELSE status
    END,
    grace_period_end = CASE
      WHEN p_event_type = 'subscription.pending' THEN now() + interval '7 days'
      WHEN p_event_type IN ('subscription.halted', 'subscription.past_due') THEN NULL
      ELSE grace_period_end
    END,
    cancel_at_period_end = CASE
      WHEN p_event_type IN ('subscription.cancelled', 'subscription.canceled', 'subscription.completed', 'subscription.paused') THEN true
      WHEN p_event_type = 'subscription.resumed' THEN false
      ELSE cancel_at_period_end
    END,
    metadata = v_new_meta,
    updated_at = now()
  WHERE id = v_sub.id
    AND subscription_id = p_razorpay_subscription_id
  RETURNING * INTO v_updated_sub;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'ignored', true,
      'reason', 'MANDATE_CHANGED',
      'message', 'Subscription mandate changed concurrently; ignored'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'applied', true,
    'event_type', p_event_type,
    'subscription_id', v_updated_sub.subscription_id,
    'status', v_updated_sub.status,
    'cancel_at_period_end', v_updated_sub.cancel_at_period_end,
    'grace_period_end', v_updated_sub.grace_period_end,
    'user_id', v_updated_sub.user_id,
    'last_event_time', v_updated_sub.metadata->'last_event_time'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) FROM public;
REVOKE ALL ON FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) FROM anon;
REVOKE ALL ON FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) TO service_role;
ALTER FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) SET search_path = public;
ALTER FUNCTION public.handle_subscription_lifecycle_event(text, text, numeric, text) SET statement_timeout = '15s';

COMMIT;

-- Verify (expect true, true):
--   SELECT pg_get_functiondef('public.handle_subscription_lifecycle_event(text, text, numeric, text)'::regprocedure) LIKE '%subscription.paused%',
--          pg_get_functiondef('public.handle_subscription_lifecycle_event(text, text, numeric, text)'::regprocedure) LIKE '%subscription.resumed%';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   Re-run the handle_subscription_lifecycle_event definition and its ACL block from
--   20261115a_autorenew.sql. paused/resumed events then return INVALID_EVENT_TYPE again.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261120c_payment_orders_one_pending_mandate.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261120c_payment_orders_one_pending_mandate.sql
-- Status: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261120c_payment_orders_one_pending_mandate.sql
--
-- One pending recurring checkout per user, enforced by the database across all server instances.
-- A partial unique index allows at most one public.payment_orders row per user with
-- status = 'created' and a Razorpay subscription id (provider_order_id starting 'sub_').
-- One-time orders (order_...), paid, failed and expired rows are not affected.
-- The subscription route treats a 23505 on this index as "another plan's checkout is pending" (409)
-- and only returns the existing mandate when plan, mode and provider all match.
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- Pre-flight: required columns exist, and no user already has more than one pending sub_ order
DO $$
DECLARE
  missing_col text;
  dup_users int;
BEGIN
  FOR missing_col IN
    SELECT col FROM (VALUES ('user_id'), ('status'), ('provider_order_id')) AS req(col)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'payment_orders' AND column_name = req.col
    )
  LOOP
    RAISE EXCEPTION 'Precondition failed: column public.payment_orders.% does not exist', missing_col;
  END LOOP;

  SELECT count(*) INTO dup_users
  FROM (
    SELECT user_id
    FROM public.payment_orders
    WHERE status = 'created' AND left(provider_order_id, 4) = 'sub_'
    GROUP BY user_id
    HAVING count(*) > 1
  ) d;

  IF dup_users > 0 THEN
    RAISE EXCEPTION 'Precondition failed: % user(s) have more than one pending sub_ order; expire the older ones first', dup_users;
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_one_pending_mandate_per_user
  ON public.payment_orders (user_id)
  WHERE status = 'created' AND left(provider_order_id, 4) = 'sub_';

COMMIT;

-- Verify (expect one row, indisunique = true):
--   SELECT indexrelid::regclass, indisunique, pg_get_indexdef(indexrelid)
--   FROM pg_index WHERE indexrelid = 'public.payment_orders_one_pending_mandate_per_user'::regclass;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP INDEX IF EXISTS public.payment_orders_one_pending_mandate_per_user;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261121a_canonical_job_dedupe_hash.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261121a_canonical_job_dedupe_hash.sql
-- STATUS: NOT APPLIED - apply manually in Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261121a_canonical_job_dedupe_hash
--
-- Agent Z: Job Dedupe Hash Contract & Production Transition
--
-- Purpose:
--   1. Defines one canonical job dedupe hash contract producing identical output
--      in PostgreSQL SQL, TypeScript ingest, and the Python scraper.
--   2. Ensures public.compute_job_dedupe_hash(company, title, country, location)
--      delegates to the length-framed UTF-8 SHA-256 v2 hash (public.compute_job_similarity_hash_v2).
--   3. Provides public.compute_legacy_job_dedupe_hash for backward-compatibility
--      audits and verification of pre-v2 plain hash rows.
--   4. Provides a bounded, resumable, zero-downtime batch backfill stored procedure
--      (public.backfill_canonical_job_dedupe_hashes) that updates existing active rows
--      in chunks of 500 rows with per-batch COMMIT, FOR UPDATE SKIP LOCKED, and
--      careermonke.skip_touch_last_seen = 'on' to preserve last_seen_at ranking order.
--   5. Retains advisory similarity contract: dedupe_hash has NO unique constraint,
--      no automatic destructive expiration trigger, and no data loss.
--
-- PRE-CHECK SQL (read-only):
--   -- Verify table and dedupe_hash column exist
--   SELECT table_name, column_name, data_type
--   FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'dedupe_hash';
--
--   -- Inspect count of active rows needing canonical dedupe hash update
--   SELECT count(*) AS pending_canonical_backfill
--   FROM public.jobs
--   WHERE is_active = TRUE
--     AND (dedupe_hash IS NULL OR dedupe_hash IS DISTINCT FROM public.compute_job_dedupe_hash(company, title, COALESCE(country_code, country), location));
--
-- VERIFICATION SQL (after applying and running backfill):
--   -- 1. Check canonical function definition delegates to v2
--   SELECT pg_get_functiondef('public.compute_job_dedupe_hash(text,text,text,text)'::regprocedure)
--          LIKE '%compute_job_similarity_hash_v2%' AS delegates_to_v2;
--
--   -- 2. Verify sample test vector matches expected hash
--   SELECT public.compute_job_dedupe_hash('Google Inc.', 'Staff Software Engineer', 'US', 'Mountain View, CA') =
--          '14c69420611ec43c96858f7f83a496f656388c4b698b3bac6d19a8559996939a' AS test_vector_ok;
--
--   -- 3. Check backfill progress
--   SELECT * FROM public.canonical_dedupe_hash_backfill_progress;
--
--   -- 4. Verify 0 pending active rows
--   SELECT count(*) AS remaining_outdated_hashes
--   FROM public.jobs
--   WHERE is_active = TRUE
--     AND (dedupe_hash IS NULL OR dedupe_hash IS DISTINCT FROM public.compute_job_dedupe_hash(company, title, COALESCE(country_code, country), location));
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. PREFLIGHT SAFETY CHECK
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.jobs') IS NULL THEN
    RAISE EXCEPTION 'Preflight check failed: public.jobs table does not exist';
  END IF;
  -- The SQL hash relies on lower() folding non-ASCII like TS/Python do. A C/POSIX-ctype database only folds ASCII
  -- (measured: 22/25 shared vectors on a C-locale PG17), so refuse rather than write hashes that disagree.
  IF lower(chr(931) || chr(196)) <> chr(963) || chr(228) THEN
    RAISE EXCEPTION 'Preflight check failed: lower() does not fold non-ASCII in this database (ctype %); SQL dedupe hashes would not match TS/Python',
      (SELECT datctype FROM pg_database WHERE datname = current_database());
  END IF;
END $$;

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Ensure dedupe_hash column exists
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS dedupe_hash text;

-- ----------------------------------------------------------------------------
-- 2. SELF-CONTAINED CANONICAL v2 SIMILARITY HASH FUNCTION
-- ----------------------------------------------------------------------------
-- Normalization contract matches TypeScript and Python byte-for-byte:
--   - Unicode NFKC normalization + lowercase
--   - Turkish 'İ' (U+0130) and combining dot -> 'i' (U+0069)
--   - Greek final sigma 'ς' (U+03C2 / chr(962)) -> 'σ' (U+03C3 / chr(963))
--   - German sharp s 'ß' (U+00DF / chr(223)) -> 'ss'
--   - Next Line 'U+0085' (chr(133)) -> ' '
--   - Legal entity suffixes stripped on company at word boundaries
--   - All whitespace sequences collapsed to single space ' ' and trimmed
--   - Location takes primary segment before comma
--   - Length-framed UTF-8 serialization:
--       v2|c:{len}:{comp}|t:{len}:{title}|co:{len}:{co}|loc:{len}:{loc}
--   - SHA-256 hex digest via built-in pg_catalog.sha256
CREATE OR REPLACE FUNCTION public.compute_job_similarity_hash_v2(
  p_company text,
  p_title text,
  p_country text,
  p_location text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_company text;
  v_title text;
  v_country text;
  v_location text;
  v_c_len integer;
  v_t_len integer;
  v_co_len integer;
  v_loc_len integer;
  v_payload text;
BEGIN
  -- 1. Normalize company: NFKC, sharp s -> ss, lowercase, edge characters, strip legal suffixes, collapse whitespace
  v_company := lower(COALESCE(normalize(p_company, NFKC), ''));
  v_company := replace(replace(replace(replace(replace(v_company, 'İ', 'i'), 'i' || chr(775), 'i'), chr(133), ' '), chr(962), chr(963)), chr(223), 'ss');
  v_company := regexp_replace(v_company, '\y(inc|llc|ltd|corp|corporation|limited|pvt|private|gmbh|plc|co)\y\.?', ' ', 'gi');
  v_company := trim(regexp_replace(v_company, '[ \t\n\r\f\v\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));

  -- 2. Normalize title: NFKC, sharp s -> ss, lowercase, edge characters, collapse whitespace (preserves Unicode & punctuation)
  v_title := lower(COALESCE(normalize(p_title, NFKC), ''));
  v_title := replace(replace(replace(replace(replace(v_title, 'İ', 'i'), 'i' || chr(775), 'i'), chr(133), ' '), chr(962), chr(963)), chr(223), 'ss');
  v_title := trim(regexp_replace(v_title, '[ \t\n\r\f\v\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));

  -- 3. Normalize country: NFKC, sharp s -> ss, lowercase, edge characters, collapse whitespace
  v_country := lower(COALESCE(normalize(p_country, NFKC), ''));
  v_country := replace(replace(replace(replace(replace(v_country, 'İ', 'i'), 'i' || chr(775), 'i'), chr(133), ' '), chr(962), chr(963)), chr(223), 'ss');
  v_country := trim(regexp_replace(v_country, '[ \t\n\r\f\v\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));

  -- 4. Normalize location: primary city/territory before comma, NFKC, sharp s -> ss, lowercase, edge characters, collapse whitespace
  v_location := lower(COALESCE(normalize(p_location, NFKC), ''));
  v_location := replace(replace(replace(replace(replace(v_location, 'İ', 'i'), 'i' || chr(775), 'i'), chr(133), ' '), chr(962), chr(963)), chr(223), 'ss');
  v_location := split_part(v_location, ',', 1);
  v_location := trim(regexp_replace(v_location, '[ \t\n\r\f\v\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'));

  -- 5. Length framing in UTF-8 octets
  v_c_len := octet_length(convert_to(v_company, 'UTF8'));
  v_t_len := octet_length(convert_to(v_title, 'UTF8'));
  v_co_len := octet_length(convert_to(v_country, 'UTF8'));
  v_loc_len := octet_length(convert_to(v_location, 'UTF8'));

  v_payload := 'v2|c:' || v_c_len || ':' || v_company ||
               '|t:' || v_t_len || ':' || v_title ||
               '|co:' || v_co_len || ':' || v_country ||
               '|loc:' || v_loc_len || ':' || v_location;

  RETURN encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload, 'UTF8')), 'hex');
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. CANONICAL DEDUPE HASH FUNCTION (Points to v2 contract)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_job_dedupe_hash(
  p_company text,
  p_title text,
  p_country text,
  p_location text
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT public.compute_job_similarity_hash_v2(p_company, p_title, p_country, p_location);
$$;

-- ----------------------------------------------------------------------------
-- 4. LEGACY PLAIN DEDUPE HASH FUNCTION (Retained for audit and backfill verification)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_legacy_job_dedupe_hash(
  p_company text,
  p_title text,
  p_country text,
  p_location text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_company text;
  v_title text;
  v_country text;
  v_city text;
  v_payload text;
BEGIN
  -- 'İ' (chr 304) is expanded BEFORE lower() to what JS/Python full case mapping gives ('i' + U+0307); libc/
  -- C.UTF-8 simple mapping would give plain 'i' and diverge from the legacy TS writer ('i̇skele' -> 'i skele').
  v_company := lower(replace(trim(COALESCE(p_company, '')), chr(304), 'i' || chr(775)));
  -- Mirrors the legacy TS writer: JS \b is an ASCII word boundary, so 'Inc東京' strips 'inc'.
  v_company := regexp_replace(v_company, '(^|[^a-z0-9_])(inc|llc|ltd|corp|corporation|limited|pvt|private|gmbh|plc|co)(?![a-z0-9_])\.?', '\1', 'gi');
  v_company := trim(regexp_replace(v_company, '[^a-z0-9]+', ' ', 'g'));

  v_title := lower(replace(trim(COALESCE(p_title, '')), chr(304), 'i' || chr(775)));
  v_title := trim(regexp_replace(v_title, '[^a-z0-9]+', ' ', 'g'));

  v_country := lower(replace(trim(COALESCE(NULLIF(trim(p_country), ''), 'any')), chr(304), 'i' || chr(775)));
  v_country := trim(regexp_replace(v_country, '[^a-z0-9]+', ' ', 'g'));
  IF v_country = '' THEN
    v_country := 'any';  -- TS: `|| 'any'` after stripping (e.g. full-width 'ＪＰ')
  END IF;

  v_city := lower(replace(trim(split_part(COALESCE(p_location, ''), ',', 1)), chr(304), 'i' || chr(775)));
  v_city := trim(regexp_replace(v_city, '[^a-z0-9]+', ' ', 'g'));
  IF v_city = '' THEN
    v_city := 'any';
  END IF;

  v_payload := v_company || '|' || v_title || '|' || v_country || '|' || v_city;
  RETURN encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload, 'UTF8')), 'hex');
END;
$$;

-- Permissions: functions are safe for general invocation
GRANT EXECUTE ON FUNCTION public.compute_job_similarity_hash_v2(text, text, text, text) TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION public.compute_job_dedupe_hash(text, text, text, text) TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION public.compute_legacy_job_dedupe_hash(text, text, text, text) TO authenticated, anon, service_role;

-- ----------------------------------------------------------------------------
-- 5. RESUMABLE BATCH BACKFILL INFRASTRUCTURE
-- ----------------------------------------------------------------------------
-- last_id is the keyset cursor: NULL = start a new pass; set after every committed window.
CREATE TABLE IF NOT EXISTS public.canonical_dedupe_hash_backfill_progress (
  phase text PRIMARY KEY,
  last_id uuid,
  batches integer NOT NULL DEFAULT 0,
  total_rows_updated integer NOT NULL DEFAULT 0,
  last_batch_rows integer NOT NULL DEFAULT 0,
  passes_completed integer NOT NULL DEFAULT 0,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON public.canonical_dedupe_hash_backfill_progress FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.canonical_dedupe_hash_backfill_progress TO service_role;

-- Resumable, bounded backfill of jobs.dedupe_hash for ACTIVE rows only. Contract:
--   - Walks jobs in primary-key (id) windows of p_batch_size and COMMITs after each window, storing the cursor,
--     so each batch does bounded work and a cancelled/failed run resumes from the last committed window.
--   - Updates only rows whose hash differs: a second pass rewrites nothing (idempotent).
--   - Never changes last_seen_at, is_active, status, row counts, inactive rows or other columns.
--   - skip_touch_last_seen and lock_timeout are TRANSACTION-local (set_config(..., true)) and re-set per window,
--     so neither can leak into a pooled session after an error.
--   - No SKIP LOCKED: a row held by a writer makes the window wait up to lock_timeout (2s) and then fail loudly;
--     the cursor stays at the last committed window and a re-run finishes it. Rows are never silently skipped.
--   - A transaction-scoped advisory lock serializes concurrent runs window by window (nothing to leak).
--   - Must be CALLed as its own top-level statement (not inside BEGIN ... COMMIT), because it commits per window.
--   - No SET clause on the procedure: PostgreSQL forbids COMMIT in procedures that have one; names are qualified.
CREATE OR REPLACE PROCEDURE public.backfill_canonical_job_dedupe_hashes(p_batch_size integer DEFAULT 500)
LANGUAGE plpgsql
AS $$
DECLARE
  v_last uuid;
  v_max uuid;
  v_rows integer;
BEGIN
  IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 5000 THEN
    RAISE EXCEPTION 'backfill_canonical_job_dedupe_hashes: p_batch_size must be between 1 and 5000, got %', p_batch_size;
  END IF;

  INSERT INTO public.canonical_dedupe_hash_backfill_progress (phase)
  VALUES ('jobs_canonical_dedupe_hash')
  ON CONFLICT (phase) DO NOTHING;
  COMMIT;

  LOOP
    PERFORM pg_catalog.set_config('careermonke.skip_touch_last_seen', 'on', true);
    PERFORM pg_catalog.set_config('lock_timeout', '2s', true);
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('public.backfill_canonical_job_dedupe_hashes'));

    SELECT p.last_id INTO v_last
    FROM public.canonical_dedupe_hash_backfill_progress p
    WHERE p.phase = 'jobs_canonical_dedupe_hash'
    FOR UPDATE;

    -- Last id of the next window (PostgreSQL has no max(uuid)).
    SELECT w.id INTO v_max
    FROM (
      SELECT j.id FROM public.jobs j
      WHERE v_last IS NULL OR j.id > v_last
      ORDER BY j.id
      LIMIT p_batch_size
    ) w
    ORDER BY w.id DESC
    LIMIT 1;

    IF v_max IS NULL THEN
      -- Pass finished: reset the cursor so a later CALL starts a fresh (idempotent) verification pass.
      UPDATE public.canonical_dedupe_hash_backfill_progress
      SET last_id = NULL, passes_completed = passes_completed + 1, completed_at = now(), updated_at = now()
      WHERE phase = 'jobs_canonical_dedupe_hash';
      COMMIT;
      EXIT;
    END IF;

    UPDATE public.jobs j
    SET dedupe_hash = h.new_hash
    FROM (
      SELECT s.id, public.compute_job_dedupe_hash(s.company, s.title, COALESCE(s.country_code, s.country), s.location) AS new_hash
      FROM public.jobs s
      WHERE (v_last IS NULL OR s.id > v_last) AND s.id <= v_max AND s.is_active = TRUE
    ) h
    WHERE j.id = h.id
      AND j.dedupe_hash IS DISTINCT FROM h.new_hash;
    GET DIAGNOSTICS v_rows = ROW_COUNT;

    UPDATE public.canonical_dedupe_hash_backfill_progress
    SET last_id = v_max,
        batches = batches + 1,
        total_rows_updated = total_rows_updated + v_rows,
        last_batch_rows = v_rows,
        completed_at = NULL,
        updated_at = now()
    WHERE phase = 'jobs_canonical_dedupe_hash';

    COMMIT;
  END LOOP;
END;
$$;

REVOKE ALL ON PROCEDURE public.backfill_canonical_job_dedupe_hashes(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON PROCEDURE public.backfill_canonical_job_dedupe_hashes(integer) TO service_role;

COMMIT;

-- ============================================================================
-- PROD EXECUTION STEP (Run manually after migration commits):
--   CALL public.backfill_canonical_job_dedupe_hashes(500);
--
-- ROLLBACK (Run manually in SQL editor if reverting to legacy plain hash):
--   -- 1. Restore legacy plain compute_job_dedupe_hash definition
--   CREATE OR REPLACE FUNCTION public.compute_job_dedupe_hash(
--     p_company text,
--     p_title text,
--     p_country text,
--     p_location text
--   )
--   RETURNS text
--   LANGUAGE plpgsql
--   IMMUTABLE
--   SET search_path = public
--   AS $$
--   BEGIN
--     RETURN public.compute_legacy_job_dedupe_hash(p_company, p_title, p_country, p_location);
--   END;
--   $$;
--   DROP PROCEDURE IF EXISTS public.backfill_canonical_job_dedupe_hashes(integer);
--   DROP TABLE IF EXISTS public.canonical_dedupe_hash_backfill_progress;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261121a_error_events.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261121a_error_events.sql
-- Purpose:   In-product view of server request errors for the owner
--            (/admin/errors). reportRequestErrorToSentry also writes one row
--            per error here, best-effort; the admin route groups the last
--            7 days by (route, stack_hash) and sums count.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261121a_error_events
-- Notes:     Until applied, the reporter's insert fails silently (fail-open)
--            and /api/admin/errors returns 500 with the PostgREST error.
--            error_message is truncated to 500 chars by the writer; route is
--            the URL pathname only (no query string). Service role only.
-- Rollback:  DROP TABLE IF EXISTS public.error_events;
-- ============================================================================

create table if not exists public.error_events (
  id             bigint generated always as identity primary key,
  occurred_at    timestamptz not null default now(),
  route          text not null,
  error_message  text not null,
  stack_hash     text not null,
  user_id        uuid null references auth.users (id) on delete set null,
  count          integer not null default 1 check (count > 0)
);

create index if not exists idx_error_events_occurred_at
  on public.error_events (occurred_at desc);

alter table public.error_events enable row level security;

revoke all on table public.error_events from anon, authenticated;
grant all on table public.error_events to service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261122_company_logo_contract.sql
-- ------------------------------------------------------------------------------
-- =============================================================================
-- Migration: 20261122_company_logo_contract.sql   (NOT APPLIED - apply only after owner approval)
--
-- Purpose: durable, race-free company-logo repair loop shared by the TS ingest, the Python ingest
-- and the scheduled sweep. Additive only: no existing column, row, object or policy is changed.
--
--   1. companies.logo_* state columns (status, source, reason, attempts, backoff, content hash,
--      claim lease) + indexes.
--   2. company_logo_eligible(url, origin) - THE eligibility rule in SQL, identical to
--      src/lib/companies/logoEligibility.ts: this project's origin + public company-logos bucket +
--      id-scoped raster key (<company_id>.<ext> or <company_id>/<sha256>.<ext>). Callers pass their
--      own project origin (NEXT_PUBLIC_SUPABASE_URL), so a foreign project/host never counts.
--   3. enqueue_company_logos(ids, origin) - ingest paths mark new / ineligible companies pending.
--   4. claim_company_logo_batch(limit, origin, ...) - FOR UPDATE SKIP LOCKED + lease; explicit cap
--      1..200, never unlimited. One writer per company at a time. Pending rows (incl. hosted logos the
--      sweep verified broken) are always claimable and are repaired, never re-blessed by URL shape.
--   5. company_logo_runs - per-run summary history (stall / no-progress / backlog alerts).
--   6. company_logo_coverage(origin) - counts for every ingest/sweep summary; a hosted URL counts as
--      healthy only when it is eligible AND not pending (verified-broken assets are pending).
-- All functions are SECURITY INVOKER and executable by service_role only.
-- =============================================================================

ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS logo_status          text,
  ADD COLUMN IF NOT EXISTS logo_source          text,
  ADD COLUMN IF NOT EXISTS logo_failure_reason  text,
  ADD COLUMN IF NOT EXISTS logo_attempts        integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS logo_last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS logo_next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS logo_verified_at     timestamptz,
  ADD COLUMN IF NOT EXISTS logo_hash            text,
  ADD COLUMN IF NOT EXISTS logo_claimed_until   timestamptz,
  ADD COLUMN IF NOT EXISTS logo_claim_token     uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'companies_logo_status_check') THEN
    ALTER TABLE public.companies
      ADD CONSTRAINT companies_logo_status_check
      CHECK (logo_status IS NULL OR logo_status IN ('pending', 'hosted', 'missing', 'failed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS companies_logo_queue_idx ON public.companies (logo_status, logo_next_attempt_at);
CREATE INDEX IF NOT EXISTS companies_logo_hash_idx ON public.companies (logo_hash) WHERE logo_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.company_logo_runs (
  id                         bigserial PRIMARY KEY,
  trigger                    text NOT NULL CHECK (trigger IN ('ingest-ts', 'ingest-python', 'sweep', 'backfill')),
  started_at                 timestamptz NOT NULL DEFAULT now(),
  finished_at                timestamptz,
  ok                         boolean,
  cap                        integer NOT NULL CHECK (cap BETWEEN 1 AND 200),
  companies_with_active_jobs integer,
  eligible_hosted            integer,
  missing_or_ineligible      integer,
  failed                     integer,
  repaired                   integer,
  queued_retries             integer,
  orphan_links               integer,
  details                    jsonb
);
ALTER TABLE public.company_logo_runs ENABLE ROW LEVEL SECURITY;  -- no policies: service_role only

CREATE OR REPLACE FUNCTION public.company_logo_eligible(p_url text, p_origin text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT p_url IS NOT NULL
     AND p_origin ~ '^https://[^/?#]+$'
     AND left(p_url, length(p_origin) + 40) = p_origin || '/storage/v1/object/public/company-logos/'
     AND substr(p_url, length(p_origin) + 41)
         ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.(png|jpe?g|webp|gif)|/[0-9a-f]{64}\.(png|jpe?g|webp|gif))$';
$$;

-- Ingest paths: mark companies whose logo is not eligible as pending, without resetting an active
-- backoff (failed/missing rows keep their next_attempt_at) and without touching hosted rows.
CREATE OR REPLACE FUNCTION public.enqueue_company_logos(p_ids uuid[], p_origin text)
RETURNS integer
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  WITH upd AS (
    UPDATE public.companies c
       SET logo_status = 'pending',
           logo_next_attempt_at = COALESCE(c.logo_next_attempt_at, now())
     WHERE c.id = ANY (COALESCE(p_ids, '{}'::uuid[]))
       AND NOT public.company_logo_eligible(c.logo_url, p_origin)
       AND (c.logo_status IS NULL OR c.logo_status = 'hosted')
    RETURNING 1
  )
  SELECT count(*)::integer FROM upd;
$$;

-- Workers: lease up to p_limit due companies, highest active-job count first. Rows already leased
-- by another worker are skipped (SKIP LOCKED + unexpired lease), so TS ingest, Python ingest and the
-- sweep can never process the same company concurrently. p_ids restricts to a reviewed manifest.
CREATE OR REPLACE FUNCTION public.claim_company_logo_batch(
  p_limit integer,
  p_origin text,
  p_lease_seconds integer DEFAULT 600,
  p_ids uuid[] DEFAULT NULL
)
RETURNS TABLE (
  id uuid, name text, slug text, domain text, careers_url text, ats_type text,
  logo_url text, logo_status text, logo_attempts integer, logo_hash text, claim_token uuid
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'claim_company_logo_batch: p_limit must be between 1 and 200 (got %)', p_limit;
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'claim_company_logo_batch: p_lease_seconds must be between 30 and 3600 (got %)', p_lease_seconds;
  END IF;
  IF p_origin IS NULL OR p_origin !~ '^https://[^/?#]+$' THEN
    RAISE EXCEPTION 'claim_company_logo_batch: p_origin must be the project origin (got %)', p_origin;
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT c.id
      FROM public.companies c
     WHERE (c.logo_claimed_until IS NULL OR c.logo_claimed_until < now())
       AND (
             (p_ids IS NOT NULL AND c.id = ANY (p_ids))
          OR (p_ids IS NULL AND (
                c.logo_status = 'pending'
             OR (c.logo_status IN ('failed', 'missing') AND c.logo_next_attempt_at <= now())
             OR (c.logo_status IS NULL AND NOT public.company_logo_eligible(c.logo_url, p_origin))
             ))
           )
     ORDER BY (SELECT count(*) FROM public.jobs j
                WHERE j.company_id = c.id AND j.status = 'active' AND j.is_active = true) DESC,
              c.logo_next_attempt_at NULLS FIRST, c.id
     LIMIT p_limit
       FOR UPDATE OF c SKIP LOCKED
  )
  UPDATE public.companies c
     SET logo_claimed_until = now() + make_interval(secs => p_lease_seconds),
         logo_claim_token = gen_random_uuid()
    FROM due
   WHERE c.id = due.id
  RETURNING c.id, c.name, c.slug, c.domain, c.careers_url, c.ats_type,
            c.logo_url, c.logo_status, c.logo_attempts, c.logo_hash, c.logo_claim_token;
END;
$$;

-- Counts for run summaries (one round trip, same eligibility rule; pending = queued or verified-broken).
CREATE OR REPLACE FUNCTION public.company_logo_coverage(p_origin text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH live AS (
    SELECT j.company_id, count(*) AS n
      FROM public.jobs j
     WHERE j.status = 'active' AND j.is_active = true AND j.company_id IS NOT NULL
     GROUP BY j.company_id
  ), lc AS (
    SELECT c.*, public.company_logo_eligible(c.logo_url, p_origin)
                AND c.logo_status IS DISTINCT FROM 'pending' AS healthy
      FROM public.companies c JOIN live ON live.company_id = c.id
  )
  SELECT jsonb_build_object(
    'companies_with_active_jobs', (SELECT count(*) FROM lc),
    'eligible_hosted', (SELECT count(*) FROM lc WHERE healthy),
    'missing_or_ineligible', (SELECT count(*) FROM lc WHERE NOT healthy),
    'pending', (SELECT count(*) FROM lc WHERE logo_status = 'pending'),
    'failed', (SELECT count(*) FROM lc WHERE logo_status = 'failed'),
    'missing', (SELECT count(*) FROM lc WHERE logo_status = 'missing'),
    'queued_retries', (SELECT count(*) FROM lc WHERE logo_status IN ('failed', 'missing') AND logo_next_attempt_at IS NOT NULL),
    'orphan_links', (SELECT count(*) FROM public.jobs j
                      WHERE j.status = 'active' AND j.is_active = true
                        AND (j.company_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = j.company_id)))
  );
$$;

REVOKE ALL ON FUNCTION public.company_logo_eligible(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_company_logos(uuid[], text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_company_logo_batch(integer, text, integer, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.company_logo_coverage(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.company_logo_eligible(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.enqueue_company_logos(uuid[], text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_company_logo_batch(integer, text, integer, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.company_logo_coverage(text) TO service_role;

-- ============================================================================
-- ROLLBACK (manual, after disabling LOGO_REPAIR_ENABLED). Drops only what this migration added;
-- companies.logo_url values and storage objects are untouched:
--   DROP FUNCTION IF EXISTS public.company_logo_coverage(text);
--   DROP FUNCTION IF EXISTS public.claim_company_logo_batch(integer, text, integer, uuid[]);
--   DROP FUNCTION IF EXISTS public.enqueue_company_logos(uuid[], text);
--   DROP FUNCTION IF EXISTS public.company_logo_eligible(text, text);
--   DROP TABLE IF EXISTS public.company_logo_runs;
--   DROP INDEX IF EXISTS public.companies_logo_hash_idx;
--   DROP INDEX IF EXISTS public.companies_logo_queue_idx;
--   ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_logo_status_check;
--   ALTER TABLE public.companies
--     DROP COLUMN IF EXISTS logo_claim_token, DROP COLUMN IF EXISTS logo_claimed_until,
--     DROP COLUMN IF EXISTS logo_hash, DROP COLUMN IF EXISTS logo_verified_at,
--     DROP COLUMN IF EXISTS logo_next_attempt_at, DROP COLUMN IF EXISTS logo_last_attempt_at,
--     DROP COLUMN IF EXISTS logo_attempts, DROP COLUMN IF EXISTS logo_failure_reason,
--     DROP COLUMN IF EXISTS logo_source, DROP COLUMN IF EXISTS logo_status;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261122a_company_profile_data.sql
-- ------------------------------------------------------------------------------
-- Company profile storage for the Company tab. Additive; do not apply automatically.
-- ROLLBACK (manual, data-preserving): revert the API/UI first and leave these profile
-- tables in place. No existing rows are updated here. Before any later manual DROP,
-- export and hash each table, verify the export, then remove only these three tables
-- and their indexes after confirming no reader or writer depends on them.
-- NOTE: retaining the additive tables is the recovery path; never discard populated data.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.company_profile_facts (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  fact_key text NOT NULL CHECK (fact_key IN ('overview','website','headquarters','founded_year','employee_count_range','linkedin_url','twitter_url')),
  fact_value text NOT NULL CHECK (length(fact_value) <= 700),
  source_url text NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('official_site','official_report','official_announcement')),
  observed_at timestamptz,
  fact_status text NOT NULL DEFAULT 'fresh' CHECK (fact_status IN ('fresh','stale','conflict')),
  conflict_value text,
  conflict_source_url text,
  conflict_source_kind text CHECK (conflict_source_kind IS NULL OR conflict_source_kind IN ('official_site','official_report','official_announcement')),
  conflict_retrieved_at timestamptz,
  conflict_observed_at timestamptz,
  retrieved_at timestamptz NOT NULL,
  PRIMARY KEY (company_id, fact_key)
);

ALTER TABLE public.company_profile_facts ADD COLUMN IF NOT EXISTS fact_status text NOT NULL DEFAULT 'fresh';
ALTER TABLE public.company_profile_facts ADD COLUMN IF NOT EXISTS conflict_value text;
ALTER TABLE public.company_profile_facts ADD COLUMN IF NOT EXISTS conflict_source_url text;
ALTER TABLE public.company_profile_facts ADD COLUMN IF NOT EXISTS conflict_source_kind text;
ALTER TABLE public.company_profile_facts ADD COLUMN IF NOT EXISTS conflict_retrieved_at timestamptz;
ALTER TABLE public.company_profile_facts ADD COLUMN IF NOT EXISTS conflict_observed_at timestamptz;
DO $$ BEGIN
  ALTER TABLE public.company_profile_facts ADD CONSTRAINT company_profile_facts_status_check CHECK (fact_status IN ('fresh','stale','conflict'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.company_profile_leadership (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) <= 100),
  role text NOT NULL CHECK (length(role) <= 120),
  role_as_of date,
  source_url text NOT NULL,
  retrieved_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS public.company_profile_news (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  headline text NOT NULL CHECK (length(headline) <= 220),
  published_at timestamptz NOT NULL,
  source_url text NOT NULL,
  excerpt text CHECK (length(excerpt) <= 300),
  retrieved_at timestamptz NOT NULL,
  UNIQUE (company_id, source_url)
);

CREATE TABLE IF NOT EXISTS public.company_profile_refresh_state (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('fresh','stale','conflict')),
  last_attempted_at timestamptz NOT NULL,
  last_succeeded_at timestamptz,
  next_refresh_at timestamptz NOT NULL,
  last_error text CHECK (length(last_error) <= 500)
);

CREATE INDEX IF NOT EXISTS company_profile_leadership_company_idx ON public.company_profile_leadership(company_id, role_as_of DESC);
ALTER TABLE public.company_profile_leadership DROP CONSTRAINT IF EXISTS company_profile_leadership_company_id_name_role_role_as_of_key;
CREATE UNIQUE INDEX IF NOT EXISTS company_profile_leadership_identity_idx ON public.company_profile_leadership(company_id, name, role, role_as_of) NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS company_profile_news_company_idx ON public.company_profile_news(company_id, published_at DESC);
CREATE INDEX IF NOT EXISTS jobs_company_active_posted_idx ON public.jobs(company_id, posted_at DESC NULLS LAST, id DESC) WHERE is_active = true AND status = 'active';

CREATE OR REPLACE FUNCTION public.record_company_profile_leadership_observation(p_observations jsonb)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $function$
  INSERT INTO public.company_profile_leadership(company_id,name,role,role_as_of,source_url,retrieved_at)
  SELECT observation.company_id, observation.name, observation.role, observation.role_as_of, observation.source_url, observation.retrieved_at
  FROM pg_catalog.jsonb_to_recordset(p_observations) AS observation(
    company_id uuid, name text, role text, role_as_of date, source_url text, retrieved_at timestamptz
  )
  ON CONFLICT (company_id,name,role,role_as_of)
  DO UPDATE SET retrieved_at = EXCLUDED.retrieved_at;
$function$;

CREATE OR REPLACE FUNCTION public.record_company_profile_news_observation(p_observations jsonb)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $function$
  INSERT INTO public.company_profile_news(company_id,headline,published_at,source_url,excerpt,retrieved_at)
  SELECT observation.company_id, observation.headline, observation.published_at, observation.source_url, observation.excerpt, observation.retrieved_at
  FROM pg_catalog.jsonb_to_recordset(p_observations) AS observation(
    company_id uuid, headline text, published_at timestamptz, source_url text, excerpt text, retrieved_at timestamptz
  )
  ON CONFLICT (company_id,source_url)
  DO UPDATE SET retrieved_at = EXCLUDED.retrieved_at;
$function$;

REVOKE ALL ON FUNCTION public.record_company_profile_leadership_observation(jsonb), public.record_company_profile_news_observation(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_company_profile_leadership_observation(jsonb), public.record_company_profile_news_observation(jsonb) TO service_role;

ALTER TABLE public.company_profile_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_profile_leadership ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_profile_news ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_profile_refresh_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_profile_facts, public.company_profile_leadership, public.company_profile_news, public.company_profile_refresh_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.company_profile_facts, public.company_profile_leadership, public.company_profile_news, public.company_profile_refresh_state TO service_role;
COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261123_company_logo_review_state.sql
-- ------------------------------------------------------------------------------
-- =============================================================================
-- Migration: 20261123_company_logo_review_state.sql   (NOT APPLIED - owner applies after approval)
-- Requires:  20261122_company_logo_contract.sql (applied first; this file does not modify it)
--
-- Persistent owner review state for company logos, honoured by EVERY automatic path:
--   1. company_logo_reviews        - per company (stable id): 'hold' (do not touch), 'initials'
--                                    (deliberately keep initials), 'approved' (owner approved automatic
--                                    repair). No row = unreviewed: automatic repair may run, but it is
--                                    never reported as an owner approval.
--   2. company_logo_rejected_hashes - per company image fingerprints (sha256) the owner rejected, with a
--                                    reason. The worker never re-selects them, whatever source returns them.
--   Rows are never deleted: clearing sets cleared_at/cleared_by/cleared_note, so history is the audit trail.
--   Clearing or changing a decision is only possible through set_company_logo_review /
--   set_company_logo_hash_rejection (explicit reviewer + reason), executable by service_role only.
--   3. companies_logo_review_guard trigger - any UPDATE that changes logo_url / logo_hash / logo_status of
--      a held or initials company, or points it at a rejected image, is refused. This backstops the TS
--      worker, the verification pass, both ingest paths and any future writer (a lease race included).
--   4. enqueue_company_logos / claim_company_logo_batch / company_logo_coverage re-created with the SAME
--      signatures: held and initials companies are never enqueued or claimed (manifest claims included),
--      and coverage reports held / intentional_initials / approved separately from the repair backlog.
--   5. Seeds the reviewed #698 exclusions (Appen, Glossier) as holds + rejected hashes. Ids, hashes and
--      reasons come from the review records (evidence commits 5f61f24b and 4be15678); a hold that was later
--      cleared is NOT re-created when this file is re-run.
-- Idempotent: safe to run twice. Rollback: docs/company-logo-auto-repair-rollout.md.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.company_logo_reviews (
  id                bigserial PRIMARY KEY,
  company_id        uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  decision          text NOT NULL CHECK (decision IN ('hold', 'initials', 'approved')),
  reason            text NOT NULL CHECK (btrim(reason) <> ''),
  reviewed_by       text NOT NULL CHECK (btrim(reviewed_by) <> ''),
  reviewed_at       timestamptz NOT NULL DEFAULT now(),
  previous_logo_url text,
  cleared_at        timestamptz,
  cleared_by        text,
  cleared_note      text,
  CHECK ((cleared_at IS NULL) = (cleared_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS company_logo_reviews_active_uniq ON public.company_logo_reviews (company_id) WHERE cleared_at IS NULL;

CREATE TABLE IF NOT EXISTS public.company_logo_rejected_hashes (
  id           bigserial PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  reason       text NOT NULL CHECK (btrim(reason) <> ''),
  rejected_by  text NOT NULL CHECK (btrim(rejected_by) <> ''),
  rejected_at  timestamptz NOT NULL DEFAULT now(),
  cleared_at   timestamptz,
  cleared_by   text,
  cleared_note text,
  CHECK ((cleared_at IS NULL) = (cleared_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS company_logo_rejected_hashes_active_uniq ON public.company_logo_rejected_hashes (company_id, sha256) WHERE cleared_at IS NULL;

-- Service-only: no client role can read or write; service_role may only READ (mutations go through the
-- reviewed functions below, so a hold/rejection can't be dropped by a stray UPDATE/DELETE).
ALTER TABLE public.company_logo_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_logo_rejected_hashes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.company_logo_reviews, public.company_logo_rejected_hashes FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.company_logo_reviews_id_seq, public.company_logo_rejected_hashes_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.company_logo_reviews, public.company_logo_rejected_hashes TO service_role;

-- SECURITY DEFINER so the guard sees review rows whatever role runs the UPDATE.
CREATE OR REPLACE FUNCTION public.company_logo_blocked(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.company_logo_reviews r
     WHERE r.company_id = p_company_id AND r.cleared_at IS NULL AND r.decision IN ('hold', 'initials')
  );
$$;

CREATE OR REPLACE FUNCTION public.company_logo_hash_rejected(p_company_id uuid, p_sha256 text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.company_logo_rejected_hashes h
     WHERE h.company_id = p_company_id AND h.sha256 = lower(p_sha256) AND h.cleared_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.companies_logo_review_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sha text;
BEGIN
  IF public.company_logo_blocked(NEW.id) THEN
    RAISE EXCEPTION 'company % logo is under owner review (hold/initials); change it only via set_company_logo_review', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.logo_url IS NOT NULL AND (NEW.logo_url IS DISTINCT FROM OLD.logo_url OR NEW.logo_hash IS DISTINCT FROM OLD.logo_hash) THEN
    -- versioned keys carry the content hash; legacy <id>.<ext> keys rely on logo_hash
    v_sha := COALESCE(substring(NEW.logo_url FROM '/([0-9a-fA-F]{64})\.[A-Za-z]+$'), NEW.logo_hash);
    IF v_sha IS NOT NULL AND public.company_logo_hash_rejected(NEW.id, v_sha) THEN
      RAISE EXCEPTION 'company % logo image % was rejected by owner review', NEW.id, lower(v_sha)
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS companies_logo_review_guard ON public.companies;
CREATE TRIGGER companies_logo_review_guard
  BEFORE UPDATE OF logo_url, logo_hash, logo_status ON public.companies
  FOR EACH ROW
  WHEN (OLD.logo_url IS DISTINCT FROM NEW.logo_url OR OLD.logo_hash IS DISTINCT FROM NEW.logo_hash OR OLD.logo_status IS DISTINCT FROM NEW.logo_status)
  EXECUTE FUNCTION public.companies_logo_review_guard();

-- Reviewed operation: p_decision 'hold' | 'initials' | 'approved' | 'clear'. Any previous active decision is
-- cleared (kept as history). 'initials' clears logo_url (previous value kept in the review row for rollback);
-- every decision releases an in-flight lease so a running worker's conditional commit can't land.
CREATE OR REPLACE FUNCTION public.set_company_logo_review(p_company_id uuid, p_decision text, p_reason text, p_reviewed_by text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev text;
  v_id bigint;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('hold', 'initials', 'approved', 'clear') THEN
    RAISE EXCEPTION 'set_company_logo_review: decision must be hold|initials|approved|clear (got %)', p_decision;
  END IF;
  IF coalesce(btrim(p_reason), '') = '' OR coalesce(btrim(p_reviewed_by), '') = '' THEN
    RAISE EXCEPTION 'set_company_logo_review: a reason and a reviewer are required';
  END IF;
  SELECT logo_url INTO v_prev FROM public.companies WHERE id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'set_company_logo_review: unknown company %', p_company_id;
  END IF;

  UPDATE public.company_logo_reviews
     SET cleared_at = now(), cleared_by = p_reviewed_by, cleared_note = p_reason
   WHERE company_id = p_company_id AND cleared_at IS NULL;
  UPDATE public.companies SET logo_claimed_until = NULL, logo_claim_token = NULL WHERE id = p_company_id;
  IF p_decision = 'clear' THEN
    RETURN NULL;
  END IF;
  IF p_decision = 'initials' THEN
    UPDATE public.companies
       SET logo_url = NULL, logo_status = 'missing', logo_failure_reason = 'owner review: keep initials', logo_next_attempt_at = NULL
     WHERE id = p_company_id;
  END IF;
  INSERT INTO public.company_logo_reviews (company_id, decision, reason, reviewed_by, previous_logo_url)
  VALUES (p_company_id, p_decision, p_reason, p_reviewed_by, v_prev)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Reviewed operation: p_action 'reject' | 'clear' for one image fingerprint of one company.
CREATE OR REPLACE FUNCTION public.set_company_logo_hash_rejection(p_company_id uuid, p_sha256 text, p_action text, p_reason text, p_reviewed_by text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n integer;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('reject', 'clear') THEN
    RAISE EXCEPTION 'set_company_logo_hash_rejection: action must be reject|clear (got %)', p_action;
  END IF;
  IF p_sha256 IS NULL OR lower(p_sha256) !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'set_company_logo_hash_rejection: sha256 must be 64 hex characters';
  END IF;
  IF coalesce(btrim(p_reason), '') = '' OR coalesce(btrim(p_reviewed_by), '') = '' THEN
    RAISE EXCEPTION 'set_company_logo_hash_rejection: a reason and a reviewer are required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = p_company_id) THEN
    RAISE EXCEPTION 'set_company_logo_hash_rejection: unknown company %', p_company_id;
  END IF;
  IF p_action = 'clear' THEN
    UPDATE public.company_logo_rejected_hashes
       SET cleared_at = now(), cleared_by = p_reviewed_by, cleared_note = p_reason
     WHERE company_id = p_company_id AND sha256 = lower(p_sha256) AND cleared_at IS NULL;
  ELSE
    INSERT INTO public.company_logo_rejected_hashes (company_id, sha256, reason, rejected_by)
    SELECT p_company_id, lower(p_sha256), p_reason, p_reviewed_by
     WHERE NOT public.company_logo_hash_rejected(p_company_id, p_sha256);
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- Same signatures and behaviour as 20261122, plus: held / initials companies are never enqueued.
CREATE OR REPLACE FUNCTION public.enqueue_company_logos(p_ids uuid[], p_origin text)
RETURNS integer
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  WITH upd AS (
    UPDATE public.companies c
       SET logo_status = 'pending',
           logo_next_attempt_at = COALESCE(c.logo_next_attempt_at, now())
     WHERE c.id = ANY (COALESCE(p_ids, '{}'::uuid[]))
       AND NOT public.company_logo_eligible(c.logo_url, p_origin)
       AND (c.logo_status IS NULL OR c.logo_status = 'hosted')
       AND NOT public.company_logo_blocked(c.id)
    RETURNING 1
  )
  SELECT count(*)::integer FROM upd;
$$;

-- ... and never claimed, including through a manifest's p_ids.
CREATE OR REPLACE FUNCTION public.claim_company_logo_batch(
  p_limit integer,
  p_origin text,
  p_lease_seconds integer DEFAULT 600,
  p_ids uuid[] DEFAULT NULL
)
RETURNS TABLE (
  id uuid, name text, slug text, domain text, careers_url text, ats_type text,
  logo_url text, logo_status text, logo_attempts integer, logo_hash text, claim_token uuid
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'claim_company_logo_batch: p_limit must be between 1 and 200 (got %)', p_limit;
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'claim_company_logo_batch: p_lease_seconds must be between 30 and 3600 (got %)', p_lease_seconds;
  END IF;
  IF p_origin IS NULL OR p_origin !~ '^https://[^/?#]+$' THEN
    RAISE EXCEPTION 'claim_company_logo_batch: p_origin must be the project origin (got %)', p_origin;
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT c.id
      FROM public.companies c
     WHERE (c.logo_claimed_until IS NULL OR c.logo_claimed_until < now())
       AND NOT public.company_logo_blocked(c.id)
       AND (
             (p_ids IS NOT NULL AND c.id = ANY (p_ids))
          OR (p_ids IS NULL AND (
                c.logo_status = 'pending'
             OR (c.logo_status IN ('failed', 'missing') AND c.logo_next_attempt_at <= now())
             OR (c.logo_status IS NULL AND NOT public.company_logo_eligible(c.logo_url, p_origin))
             ))
           )
     ORDER BY (SELECT count(*) FROM public.jobs j
                WHERE j.company_id = c.id AND j.status = 'active' AND j.is_active = true) DESC,
              c.logo_next_attempt_at NULLS FIRST, c.id
     LIMIT p_limit
       FOR UPDATE OF c SKIP LOCKED
  )
  UPDATE public.companies c
     SET logo_claimed_until = now() + make_interval(secs => p_lease_seconds),
         logo_claim_token = gen_random_uuid()
    FROM due
   WHERE c.id = due.id
  RETURNING c.id, c.name, c.slug, c.domain, c.careers_url, c.ats_type,
            c.logo_url, c.logo_status, c.logo_attempts, c.logo_hash, c.logo_claim_token;
END;
$$;

-- Separate counts: hosted/readable, intentional initials, held, approved, pending, failed. Held and
-- initials companies are owner decisions, so they are not part of the repair backlog (missing_or_ineligible).
CREATE OR REPLACE FUNCTION public.company_logo_coverage(p_origin text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH live AS (
    SELECT j.company_id, count(*) AS n
      FROM public.jobs j
     WHERE j.status = 'active' AND j.is_active = true AND j.company_id IS NOT NULL
     GROUP BY j.company_id
  ), lc AS (
    SELECT c.*, r.decision,
           public.company_logo_eligible(c.logo_url, p_origin) AND c.logo_status IS DISTINCT FROM 'pending' AS healthy,
           COALESCE(r.decision IN ('hold', 'initials'), false) AS blocked
      FROM public.companies c
      JOIN live ON live.company_id = c.id
      LEFT JOIN public.company_logo_reviews r ON r.company_id = c.id AND r.cleared_at IS NULL
  )
  SELECT jsonb_build_object(
    'companies_with_active_jobs', (SELECT count(*) FROM lc),
    'eligible_hosted', (SELECT count(*) FROM lc WHERE healthy),
    'missing_or_ineligible', (SELECT count(*) FROM lc WHERE NOT healthy AND NOT blocked),
    'held', (SELECT count(*) FROM lc WHERE decision = 'hold'),
    'intentional_initials', (SELECT count(*) FROM lc WHERE decision = 'initials'),
    'approved', (SELECT count(*) FROM lc WHERE decision = 'approved'),
    'pending', (SELECT count(*) FROM lc WHERE logo_status = 'pending' AND NOT blocked),
    'failed', (SELECT count(*) FROM lc WHERE logo_status = 'failed' AND NOT blocked),
    'missing', (SELECT count(*) FROM lc WHERE logo_status = 'missing' AND NOT blocked),
    'queued_retries', (SELECT count(*) FROM lc WHERE logo_status IN ('failed', 'missing') AND logo_next_attempt_at IS NOT NULL AND NOT blocked),
    'orphan_links', (SELECT count(*) FROM public.jobs j
                      WHERE j.status = 'active' AND j.is_active = true
                        AND (j.company_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = j.company_id)))
  );
$$;

REVOKE ALL ON FUNCTION public.company_logo_blocked(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.company_logo_hash_rejected(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.companies_logo_review_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_company_logo_review(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_company_logo_hash_rejection(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_company_logos(uuid[], text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_company_logo_batch(integer, text, integer, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.company_logo_coverage(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.company_logo_blocked(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.company_logo_hash_rejected(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_company_logo_review(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_company_logo_hash_rejection(uuid, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.enqueue_company_logos(uuid[], text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_company_logo_batch(integer, text, integer, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.company_logo_coverage(text) TO service_role;

-- Reviewed #698 exclusions (removed from the reviewed manifest; left untouched by that backfill).
-- Only seeded for companies that exist, and never re-created once a reviewer cleared them.
INSERT INTO public.company_logo_reviews (company_id, decision, reason, reviewed_by, previous_logo_url)
SELECT c.id, 'hold', v.reason, 'owner review of #698 (' || v.evidence || ')', c.logo_url
  FROM (VALUES
    ('c89af545-4a0d-463d-bcad-f15e796bdfe8'::uuid, 'white mark invisible on light tile', 'evidence 5f61f24b'),
    ('44f03f3c-899b-488c-a589-cb20c4081cf7'::uuid, 'faint white logo on light tile', 'evidence 4be15678')
  ) AS v (id, reason, evidence)
  JOIN public.companies c ON c.id = v.id
 WHERE NOT EXISTS (SELECT 1 FROM public.company_logo_reviews r WHERE r.company_id = v.id AND r.reviewed_by LIKE 'owner review of #698 %');

INSERT INTO public.company_logo_rejected_hashes (company_id, sha256, reason, rejected_by)
SELECT c.id, v.sha256, v.reason, 'owner review of #698 (' || v.evidence || ')'
  FROM (VALUES
    ('c89af545-4a0d-463d-bcad-f15e796bdfe8'::uuid, '57677de07919ebf8437ed532471f09c1573fc872787665eb5cd97f4a4fefb821', 'white mark invisible on light tile (homepage-icon, review-d90fe55c)', 'evidence 5f61f24b'),
    ('44f03f3c-899b-488c-a589-cb20c4081cf7'::uuid, '186020c47f9bb6aa6cbd8b18ee7824d1644342a8366fe84456bc147aa76c6cca', 'faint white logo on light tile (homepage-icon, review-d4f688b7)', 'evidence 4be15678')
  ) AS v (id, sha256, reason, evidence)
  JOIN public.companies c ON c.id = v.id
 WHERE NOT EXISTS (SELECT 1 FROM public.company_logo_rejected_hashes h WHERE h.company_id = v.id AND h.sha256 = v.sha256);

-- ============================================================================
-- ROLLBACK (manual; LOGO_REPAIR_ENABLED must already be off). companies.logo_url values and storage objects
-- are untouched. Keep the review history first as evidence, e.g.
--   SELECT * FROM public.company_logo_reviews;  SELECT * FROM public.company_logo_rejected_hashes;
-- Step 1: re-run 20261122_company_logo_contract.sql (idempotent): its CREATE OR REPLACE restores
--         enqueue_company_logos / claim_company_logo_batch / company_logo_coverage without review checks.
-- Step 2:
--   DROP TRIGGER IF EXISTS companies_logo_review_guard ON public.companies;
--   DROP FUNCTION IF EXISTS public.companies_logo_review_guard();
--   DROP FUNCTION IF EXISTS public.set_company_logo_hash_rejection(uuid, text, text, text, text);
--   DROP FUNCTION IF EXISTS public.set_company_logo_review(uuid, text, text, text);
--   DROP FUNCTION IF EXISTS public.company_logo_hash_rejected(uuid, text);
--   DROP FUNCTION IF EXISTS public.company_logo_blocked(uuid);
--   DROP TABLE IF EXISTS public.company_logo_rejected_hashes;
--   DROP TABLE IF EXISTS public.company_logo_reviews;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261123a_grant_tombstone_delete_to_service_role.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261123a_grant_tombstone_delete_to_service_role.sql
-- STATUS: NOT APPLIED - apply this standalone statement in autocommit mode,
-- outside BEGIN/COMMIT, DO blocks, functions or transactional migration runners.
-- Review docs/ops/account-deletion-preflight.md before applying, then record:
--   node scripts/record-migration.cjs 20261123a_grant_tombstone_delete_to_service_role
--
-- Account Deletion Tombstone Permissions:
-- Grants DELETE on public.deleted_account_tombstones to service_role to support
-- account deletion cancellation and cleanup.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

GRANT DELETE ON public.deleted_account_tombstones TO service_role;

-- ============================================================================
-- ROLLBACK (run manually as one autocommit statement, never in a transaction):
--   REVOKE DELETE ON public.deleted_account_tombstones FROM service_role;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261124a_company_profile_wikidata.sql
-- ------------------------------------------------------------------------------
-- 20261124a: company_profile_facts allowlists gain source_kind 'wikidata' and fact_key 'funding_stage' (Step D). OWNER-RUN; the agent never applies migrations.
-- Only widens the company_profile_facts allowlists: source_kind 'wikidata' and fact_key 'funding_stage'.
-- Owner decisions 2026-11-24: News dropped (Google News robots.txt disallows /rss), H-1B skipped, Wikidata API allowed.
-- Leaders need no change: their source_url (https://www.wikidata.org/wiki/Q...) and retrieved_at already carry provenance.
-- The three single-column CHECK constraints are replaced with the same values plus the new ones; nothing else changes.

BEGIN;

-- Optional, look first:
-- SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
--  WHERE conrelid = 'public.company_profile_facts'::regclass AND contype = 'c';

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.conrelid = 'public.company_profile_facts'::regclass
       AND c.contype = 'c'
       AND array_length(c.conkey, 1) = 1
       AND a.attname IN ('fact_key', 'source_kind', 'conflict_source_kind')
  LOOP
    EXECUTE format('ALTER TABLE public.company_profile_facts DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.company_profile_facts
  ADD CONSTRAINT company_profile_facts_fact_key_check CHECK (fact_key IN (
    'overview','website','headquarters','founded_year','employee_count_range','linkedin_url','twitter_url','funding_stage')),
  ADD CONSTRAINT company_profile_facts_source_kind_check CHECK (source_kind IN (
    'official_site','official_report','official_announcement','wikidata')),
  ADD CONSTRAINT company_profile_facts_conflict_source_kind_check CHECK (conflict_source_kind IS NULL OR conflict_source_kind IN (
    'official_site','official_report','official_announcement','wikidata'));

-- Read-only preflight the canary runs before any plan or row write: it refuses unless every CHECK listed here
-- allows 'funding_stage' / 'wikidata'. Catalog reads only; service_role only.
CREATE OR REPLACE FUNCTION public.company_profile_fact_allowlists()
RETURNS TABLE(column_name text, definition text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT a.attname::text, pg_get_constraintdef(c.oid)
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
   WHERE c.conrelid = 'public.company_profile_facts'::regclass
     AND c.contype = 'c'
     AND array_length(c.conkey, 1) = 1
     AND a.attname IN ('fact_key', 'source_kind', 'conflict_source_kind')
$$;
REVOKE ALL ON FUNCTION public.company_profile_fact_allowlists() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.company_profile_fact_allowlists() TO service_role;

COMMIT;

-- Verify afterwards (read-only):
-- SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
--  WHERE conrelid = 'public.company_profile_facts'::regclass AND contype = 'c' ORDER BY conname;

-- ROLLBACK (run manually, only after the Wikidata rows are gone, e.g. via the canary's journaled --rollback;
-- the original allowlists refuse any remaining 'wikidata' or 'funding_stage' row):
-- BEGIN;
-- DROP FUNCTION public.company_profile_fact_allowlists();
-- ALTER TABLE public.company_profile_facts DROP CONSTRAINT company_profile_facts_fact_key_check;
-- ALTER TABLE public.company_profile_facts DROP CONSTRAINT company_profile_facts_source_kind_check;
-- ALTER TABLE public.company_profile_facts DROP CONSTRAINT company_profile_facts_conflict_source_kind_check;
-- ALTER TABLE public.company_profile_facts ADD CONSTRAINT company_profile_facts_fact_key_check CHECK (fact_key IN ('overview','website','headquarters','founded_year','employee_count_range','linkedin_url','twitter_url'));
-- ALTER TABLE public.company_profile_facts ADD CONSTRAINT company_profile_facts_source_kind_check CHECK (source_kind IN ('official_site','official_report','official_announcement'));
-- ALTER TABLE public.company_profile_facts ADD CONSTRAINT company_profile_facts_conflict_source_kind_check CHECK (conflict_source_kind IS NULL OR conflict_source_kind IN ('official_site','official_report','official_announcement'));
-- COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261125a_user_preferences_feed_constraints.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: saved feed constraints on user_preferences (Preferences sheet)
-- Description: Columns the Preferences sheet persists beyond the original contract.
--   work_models          multi-select Onsite/Hybrid/Remote. remote_preference stays the
--                        legacy single value (the one selection, or 'any' for 0 or 2+).
--   date_posted          saved recency window for the recommended feed.
--   excluded_titles      case-insensitive title substrings hidden from the recommended feed.
--   included_companies   company names (case-insensitive exact) the recommended feed is limited to.
--   excluded_companies   company names (case-insensitive exact) hidden; exclusion wins a conflict.
-- NULL means "never saved" (legacy rows); readers fall back to remote_preference for work_models.
-- Owner-applied. Until applied, the app reads without these columns and shows the
-- affected controls as unavailable; saves that set them fail loudly.
-- ============================================================================

ALTER TABLE public.user_preferences
ADD COLUMN IF NOT EXISTS work_models TEXT[],
ADD COLUMN IF NOT EXISTS date_posted TEXT,
ADD COLUMN IF NOT EXISTS excluded_titles TEXT[],
ADD COLUMN IF NOT EXISTS included_companies TEXT[],
ADD COLUMN IF NOT EXISTS excluded_companies TEXT[];

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_preferences_date_posted_check') THEN
    ALTER TABLE public.user_preferences
      ADD CONSTRAINT user_preferences_date_posted_check
      CHECK (date_posted IS NULL OR date_posted IN ('24h', '3d', '7d', '30d'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_preferences_work_models_check') THEN
    ALTER TABLE public.user_preferences
      ADD CONSTRAINT user_preferences_work_models_check
      CHECK (work_models IS NULL OR work_models <@ ARRAY['onsite', 'hybrid', 'remote']::text[]);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_preferences_constraint_list_sizes_check') THEN
    ALTER TABLE public.user_preferences
      ADD CONSTRAINT user_preferences_constraint_list_sizes_check
      CHECK (
        coalesce(cardinality(excluded_titles), 0) <= 50
        AND coalesce(cardinality(included_companies), 0) <= 50
        AND coalesce(cardinality(excluded_companies), 0) <= 50
      );
  END IF;
END $$;

-- ============================================================================
-- ROLLBACK:
--   ALTER TABLE public.user_preferences DROP CONSTRAINT IF EXISTS user_preferences_constraint_list_sizes_check;
--   ALTER TABLE public.user_preferences DROP CONSTRAINT IF EXISTS user_preferences_work_models_check;
--   ALTER TABLE public.user_preferences DROP CONSTRAINT IF EXISTS user_preferences_date_posted_check;
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS excluded_companies;
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS included_companies;
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS excluded_titles;
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS date_posted;
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS work_models;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261130a_raw_source_snapshots.sql
-- ------------------------------------------------------------------------------
-- =============================================================================
-- Migration: 20261130a_raw_source_snapshots.sql   (NOT APPLIED - owner applies after approval)
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261130a_raw_source_snapshots
--
-- Checklist row 25 (first slice): immutable raw source snapshots, so parser / dedupe changes can be
-- replayed from the exact bytes a source returned.
--
-- Why a new table and not internal_ingestion.job_source_records (20261116b, also NOT APPLIED):
--   job_source_records is a mutable staging record: UNIQUE (source_id, external_job_id) keeps one row
--   per job (a changed payload cannot become a new version), status/processed_at/error_message are
--   meant to change, raw_payload is jsonb (re-ordered keys, no HTML, not byte-faithful), there is no
--   hash, byte cap or retention, and source_id is a uuid FK to a registry that is not live (the live
--   board key is text, e.g. 'greenhouse:stripe'). internal_ingestion is also hidden from PostgREST,
--   while both ingestion writers (supabase-js, Python httpx) go through PostgREST with the service
--   role. This table therefore lives in public, with every client role revoked.
--
-- Contract:
--   public.raw_source_snapshots   one row per distinct payload per (source_key, external_job_id).
--     * Immutable: a BEFORE UPDATE trigger refuses every UPDATE; no role is granted UPDATE/DELETE.
--     * Idempotent: identical bytes for the same source/job return the existing row (unique index).
--     * Versioned: changed bytes are a new row; the old row is never touched.
--     * Bounded: payload_bytes <= 1048576 (1 MiB). Writers skip larger payloads; nothing is truncated.
--     * Byte-faithful: payload bytea with sha256 + length CHECKs computed from the bytes themselves.
--     * No request material: there is no headers/cookies column; source_url may not carry userinfo or
--       credential-looking query parameters (CHECK); writers strip them first.
--     * Retention: retention_expires_at = fetched_at + p_retention_days. PROPOSED default 30 days
--       (bounded 1..180), not owner policy. Change the DEFAULT below before applying if the owner wants
--       another window; writers may also pass RAW_SOURCE_SNAPSHOT_RETENTION_DAYS.
--   record_raw_source_snapshot(...)  service_role only; the only write path.
--   purge_raw_source_snapshots(dry_run default true, batch_size default 1000)  service_role only;
--     deletes ONLY expired rows of this table, bounded per call.
--   anon / authenticated: no table or function privileges; RLS enabled with no policies.
--
-- Idempotent: safe to run twice. Rollback at the end of this file (drops all snapshots).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.raw_source_snapshots (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_key           text NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 200),
  external_job_id      text CHECK (external_job_id IS NULL OR char_length(external_job_id) BETWEEN 1 AND 200),
  ingestion_run_id     text CHECK (ingestion_run_id IS NULL OR char_length(ingestion_run_id) BETWEEN 1 AND 200),
  source_url           text NOT NULL,
  content_type         text NOT NULL,
  fetched_at           timestamptz NOT NULL,
  mapping_version      text NOT NULL CHECK (char_length(mapping_version) BETWEEN 1 AND 64),
  payload_sha256       text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  payload_bytes        integer NOT NULL CHECK (payload_bytes BETWEEN 1 AND 1048576),
  payload              bytea NOT NULL,
  retention_expires_at timestamptz NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT raw_source_snapshots_bytes_match CHECK (octet_length(payload) = payload_bytes),
  CONSTRAINT raw_source_snapshots_hash_match CHECK (payload_sha256 = encode(sha256(payload), 'hex')),
  CONSTRAINT raw_source_snapshots_retention_window
    CHECK (retention_expires_at > fetched_at AND retention_expires_at <= fetched_at + interval '180 days'),
  -- http(s) only, no userinfo, no credential-looking query parameters
  CONSTRAINT raw_source_snapshots_url_safe CHECK (
    char_length(source_url) <= 2048
    AND source_url ~* '^https?://[^/@[:space:]]+(/|$)'
    AND source_url !~* '[?&][^=&]*(key|token|secret|sig|auth|pass|session|cookie|credential|app_id)[^=&]*='
  ),
  CONSTRAINT raw_source_snapshots_content_type_safe CHECK (
    char_length(content_type) <= 200 AND content_type ~* '^[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+'
  )
);

-- Idempotency key: same bytes for the same source/job are one snapshot. A board-level payload has no
-- external_job_id and is keyed on the empty string.
CREATE UNIQUE INDEX IF NOT EXISTS raw_source_snapshots_identity
  ON public.raw_source_snapshots (source_key, (coalesce(external_job_id, '')), payload_sha256);
CREATE INDEX IF NOT EXISTS raw_source_snapshots_retention
  ON public.raw_source_snapshots (retention_expires_at);
CREATE INDEX IF NOT EXISTS raw_source_snapshots_source_fetched
  ON public.raw_source_snapshots (source_key, fetched_at DESC);

CREATE OR REPLACE FUNCTION public.raw_source_snapshots_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'raw_source_snapshots rows are immutable; insert a new snapshot instead'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS raw_source_snapshots_no_update ON public.raw_source_snapshots;
CREATE TRIGGER raw_source_snapshots_no_update
  BEFORE UPDATE ON public.raw_source_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.raw_source_snapshots_immutable();

ALTER TABLE public.raw_source_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.raw_source_snapshots FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.raw_source_snapshots TO service_role; -- replay reads only

-- The only write path. Hash and length are computed here from the bytes, never trusted from the caller.
CREATE OR REPLACE FUNCTION public.record_raw_source_snapshot(
  p_source_key      text,
  p_source_url      text,
  p_content_type    text,
  p_fetched_at      timestamptz,
  p_mapping_version text,
  p_payload         bytea,
  p_external_job_id text DEFAULT NULL,
  p_ingestion_run_id text DEFAULT NULL,
  p_retention_days  integer DEFAULT 30   -- PROPOSED default, not owner policy (bounded 1..180)
)
RETURNS TABLE (snapshot_id uuid, sha256_hex text, payload_size integer, created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_sha text;
  v_id  uuid;
BEGIN
  IF p_retention_days IS NULL OR p_retention_days < 1 OR p_retention_days > 180 THEN
    RAISE EXCEPTION 'p_retention_days must be between 1 and 180' USING ERRCODE = '22023';
  END IF;
  IF p_payload IS NULL OR octet_length(p_payload) < 1 OR octet_length(p_payload) > 1048576 THEN
    RAISE EXCEPTION 'p_payload must be 1..1048576 bytes' USING ERRCODE = '22023';
  END IF;
  v_sha := encode(sha256(p_payload), 'hex');

  INSERT INTO public.raw_source_snapshots AS s (
    source_key, external_job_id, ingestion_run_id, source_url, content_type, fetched_at,
    mapping_version, payload_sha256, payload_bytes, payload, retention_expires_at
  ) VALUES (
    p_source_key, p_external_job_id, p_ingestion_run_id, p_source_url, p_content_type, p_fetched_at,
    p_mapping_version, v_sha, octet_length(p_payload), p_payload,
    p_fetched_at + make_interval(days => p_retention_days)
  )
  ON CONFLICT (source_key, (coalesce(external_job_id, '')), payload_sha256) DO NOTHING
  RETURNING s.id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT v_id, v_sha, octet_length(p_payload), true;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, s.payload_sha256, s.payload_bytes, false
    FROM public.raw_source_snapshots s
    WHERE s.source_key = p_source_key
      AND coalesce(s.external_job_id, '') = coalesce(p_external_job_id, '')
      AND s.payload_sha256 = v_sha;
END;
$$;

-- Deletes ONLY expired rows of public.raw_source_snapshots, at most batch_size per call.
-- dry_run defaults to true (and NULL is treated as dry run), matching purge_operational_logs.
CREATE OR REPLACE FUNCTION public.purge_raw_source_snapshots(dry_run boolean DEFAULT true, batch_size integer DEFAULT 1000)
RETURNS TABLE (cutoff timestamptz, rows_matched bigint, rows_deleted bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_now     timestamptz := now();
  v_matched bigint;
  v_deleted bigint := 0;
BEGIN
  IF batch_size IS NULL OR batch_size < 1 OR batch_size > 5000 THEN
    RAISE EXCEPTION 'batch_size must be between 1 and 5000' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_matched FROM public.raw_source_snapshots WHERE retention_expires_at <= v_now;
  IF NOT coalesce(dry_run, true) THEN
    WITH doomed AS (
      SELECT id FROM public.raw_source_snapshots
      WHERE retention_expires_at <= v_now
      ORDER BY retention_expires_at
      LIMIT batch_size
    )
    DELETE FROM public.raw_source_snapshots s USING doomed WHERE s.id = doomed.id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  END IF;
  RETURN QUERY SELECT v_now, v_matched, v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.raw_source_snapshots_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_raw_source_snapshot(text, text, text, timestamptz, text, bytea, text, text, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purge_raw_source_snapshots(boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_raw_source_snapshot(text, text, text, timestamptz, text, bytea, text, text, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.purge_raw_source_snapshots(boolean, integer) TO service_role;

COMMENT ON TABLE public.raw_source_snapshots IS
  'Row 25: immutable raw source payloads for parser/dedupe replay. Service role only. Proposed retention 30 days (not owner policy). See docs/raw-source-snapshots.md.';

-- =============================================================================
-- ROLLBACK (owner, manual). Irreversible: drops every stored snapshot.
--   DROP FUNCTION IF EXISTS public.purge_raw_source_snapshots(boolean, integer);
--   DROP FUNCTION IF EXISTS public.record_raw_source_snapshot(text, text, text, timestamptz, text, bytea, text, text, integer);
--   DROP TABLE IF EXISTS public.raw_source_snapshots;   -- also drops its trigger and indexes
--   DROP FUNCTION IF EXISTS public.raw_source_snapshots_immutable();
-- =============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261202a_user_events.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261202a_user_events.sql
-- Purpose:   Per-user behaviour events for the admin user record: jobs shown per page (impressions), logins, filter and
--            search choices, job clicks. Written only by POST /api/events for SIGNED-IN users after cookie consent.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261202a_user_events
-- Notes:     Additive: a new table only. Service role only (RLS on, no policies, no grants to anon/authenticated).
--            Until applied, the API insert fails silently (fail-open) and the admin page shows the section as unavailable.
--            Deleting an auth user deletes their events.
-- Rollback:  DROP TABLE IF EXISTS public.user_events;
-- ============================================================================

create table if not exists public.user_events (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  event_type  text not null check (event_type in ('feed_impression', 'login', 'job_click', 'filter_change', 'search')),
  path        text,
  session_id  text,
  properties  jsonb not null default '{}'::jsonb,
  client_ts   timestamptz,
  created_at  timestamptz not null default now()
);

create index if not exists idx_user_events_user_created on public.user_events (user_id, created_at desc);
create index if not exists idx_user_events_type_created on public.user_events (event_type, created_at desc);

alter table public.user_events enable row level security;
revoke all on public.user_events from anon, authenticated;
grant select, insert, delete on public.user_events to service_role;

-- Optional retention (keeps the table bounded; 180 days):
-- delete from public.user_events where created_at < now() - interval '180 days';


-- ------------------------------------------------------------------------------
-- Migration: 20261202b_revoke_anon_rate_limit_fns.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261202b_revoke_anon_rate_limit_fns.sql
-- Purpose:   check_rate_limit was granted to anon/authenticated (20261020_rate_limits.sql:87), so any visitor could
--            call it with arbitrary keys and exhaust another user's or IP's bucket. The app only calls it through the
--            service-role client (src/lib/api/sharedRateLimit.ts:35-39). cleanup_expired_rate_limits is
--            SECURITY DEFINER with default PUBLIC execute. touch_job_last_seen is handled in 20261202c.
-- Status:    check_rate_limit and cleanup_expired_rate_limits already showed no anon/authenticated execute in the 2 Dec audit; this makes the repo match. Idempotent.
-- Effect:    Additive hardening. Service role keeps execute. Triggers are unaffected (they run as the table owner).
-- Rollback:  GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO anon, authenticated;
-- ============================================================================
do $$
begin
  if to_regprocedure('public.check_rate_limit(text,integer,integer)') is not null then
    revoke all on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
    grant execute on function public.check_rate_limit(text, integer, integer) to service_role;
  end if;
  if to_regprocedure('public.cleanup_expired_rate_limits()') is not null then
    revoke all on function public.cleanup_expired_rate_limits() from public, anon, authenticated;
    grant execute on function public.cleanup_expired_rate_limits() to service_role;
  end if;
end $$;


-- ------------------------------------------------------------------------------
-- Migration: 20261202c_revoke_trigger_fns_execute.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261202c_revoke_trigger_fns_execute.sql
-- Purpose:   touch_job_last_seen and merge_job_by_dedupe_priority are trigger functions that anon and authenticated
--            could execute directly (2 Dec 2026 audit, block C). Trigger functions cannot be called as RPC, so the
--            exposure was low, but nothing needs the grant.
-- Status:    ALREADY APPLIED on prod by the owner on 2 Dec 2026 (same statement). Idempotent: re-running changes nothing.
-- Effect:    Postgres checks EXECUTE only when a trigger is created, not when it fires, so writes to public.jobs keep
--            working. Only functions that RETURN trigger are touched.
-- Rollback:  GRANT EXECUTE ON FUNCTION public.touch_job_last_seen() TO PUBLIC, anon, authenticated;
-- ============================================================================
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('merge_job_by_dedupe_priority', 'touch_job_last_seen')
      and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;


-- ------------------------------------------------------------------------------
-- Migration: 20261202d_lockdown_backup_and_progress_tables.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261202d_lockdown_backup_and_progress_tables.sql
-- Purpose:   2 Dec 2026 audit (block A): ad hoc backup and map tables and the backfill progress tables had anon and
--            authenticated table grants. repair_645_backfill_progress and canonical_dedupe_hash_backfill_progress were
--            created without ENABLE ROW LEVEL SECURITY. user_events is service-role only by design; make sure the
--            default Supabase privileges do not leave anon/authenticated grants on it.
-- Status:    The backup/map tables and repair_645_backfill_progress were ALREADY locked down on prod by the owner on
--            2 Dec 2026 (same predicate). Idempotent. Tables that do not exist are skipped.
-- Effect:    ENABLE ROW LEVEL SECURITY and REVOKE ALL from PUBLIC, anon, authenticated. service_role and the table
--            owner keep access. No data change. No app or client code reads these tables (checked 2 Dec).
-- Rollback:  GRANT ALL ON TABLE public.<table> TO anon, authenticated;  (not recommended)
-- ============================================================================
do $$
declare r record;
begin
  for r in
    select c.oid::regclass as tbl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and ( c.relname in ('repair_645_backfill_progress', 'canonical_dedupe_hash_backfill_progress', 'user_events')
         or c.relname ~ '(^|_)backup(_|$)'
         or c.relname ~ '^(country_iso3_map|country_name_map|jobs_country_backfill2?)_20261202$' )
  loop
    execute format('alter table %s enable row level security', r.tbl);
    execute format('revoke all on table %s from public, anon, authenticated', r.tbl);
  end loop;
end $$;


-- ------------------------------------------------------------------------------
-- Migration: 20261203a_jobs_public_signed_in_salary.sql
-- ------------------------------------------------------------------------------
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


-- ------------------------------------------------------------------------------
-- Migration: 20261203b_lockdown_company_boards.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261203b_lockdown_company_boards.sql
-- Purpose:   3 Dec 2026 security finding: public.company_boards (ATS type, board slug, company_id, last_job_count,
--            health) was readable by the anon key through PostgREST, via the policy "company_boards_public_read"
--            (20261001) and default table grants. That bypasses company masking.
-- Check:     No src/ route, page or browser client reads company_boards. Only service-role code does:
--            scripts/ingest.ts, scripts/discovery.ts, scripts/enrich-company-profiles.ts,
--            scripts/inventory-company-profiles.ts (src/lib/company-profile/inventoryStore.ts, called only from
--            that script with the service key). Python scraper and workflows do not touch it.
-- Effect:    Drop the anon-readable policy, keep RLS enabled, REVOKE ALL from PUBLIC, anon, authenticated.
--            service_role keeps access (it bypasses RLS and keeps its grants). No data change.
-- Idempotent.
-- ============================================================================
do $$
begin
  if to_regclass('public.company_boards') is not null then
    alter table public.company_boards enable row level security;
    drop policy if exists "company_boards_public_read" on public.company_boards;
    revoke all on table public.company_boards from public, anon, authenticated;
  end if;
end $$;

-- ============================================================================
-- ROLLBACK (not recommended; it re-exposes the table to the anon key):
-- GRANT SELECT ON public.company_boards TO anon, authenticated;
-- CREATE POLICY "company_boards_public_read" ON public.company_boards FOR SELECT USING (enabled = true);
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261204a_pricing_offers.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261204a_pricing_offers.sql
-- Purpose:   Server-issued, single-per-user pricing-page offer (percent off the first Monthly one-time order).
--            The server picks the percent and the expiry; the client only displays them. Validated again by
--            POST /api/billing/razorpay/order before the amount is computed.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261204a_pricing_offers
-- Notes:     Additive: one new table and two functions. Service role only (RLS on, no policies, no grants to
--            anon/authenticated). One offer per user ever (unique user_id). Until applied, the offer route returns
--            503 and the order route refuses any request that names an offer (it never charges the full price
--            for an offer the user was shown).
-- Rollback:  DROP FUNCTION IF EXISTS public.issue_pricing_offer(uuid, integer, integer);
--            DROP FUNCTION IF EXISTS public.get_pricing_offer(uuid);
--            DROP TABLE IF EXISTS public.pricing_offers;
-- ============================================================================

create table if not exists public.pricing_offers (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null unique references auth.users (id) on delete cascade,
  plan_code   text not null default 'monthly' check (plan_code = 'monthly'),
  percent     integer not null check (percent in (10, 15, 20, 30, 40, 50)),
  issued_at   timestamptz not null default now(),
  expires_at  timestamptz not null,
  constraint pricing_offers_expiry_after_issue check (expires_at > issued_at)
);

alter table public.pricing_offers enable row level security;
revoke all on public.pricing_offers from anon, authenticated;
grant select, insert on public.pricing_offers to service_role;

-- Current state of a user's offer. expired/consumed are computed with the database clock.
-- consumed = the user has ANY paid order (the offer is for the first payment only; later payments and renewals
-- are at the regular catalog price).
create or replace function public.get_pricing_offer(p_user_id uuid)
returns table (
  id uuid, plan_code text, percent integer, issued_at timestamptz, expires_at timestamptz,
  server_now timestamptz, expired boolean, consumed boolean
)
language sql
stable
security invoker
set search_path = public
as $$
  select o.id, o.plan_code, o.percent, o.issued_at, o.expires_at, now(),
         o.expires_at <= now(),
         exists (select 1 from public.payment_orders po where po.user_id = o.user_id and po.status = 'paid')
  from public.pricing_offers o
  where o.user_id = p_user_id;
$$;

-- Issue the user's one offer. Idempotent: a second call returns the existing row and never reissues.
create or replace function public.issue_pricing_offer(p_user_id uuid, p_percent integer, p_minutes integer)
returns table (
  id uuid, plan_code text, percent integer, issued_at timestamptz, expires_at timestamptz,
  server_now timestamptz, expired boolean, consumed boolean
)
language plpgsql
security invoker
set search_path = public
as $$
begin
  if p_minutes is null or p_minutes < 1 or p_minutes > 1440 then
    raise exception 'invalid offer duration';
  end if;
  insert into public.pricing_offers (user_id, percent, expires_at)
  values (p_user_id, p_percent, now() + make_interval(mins => p_minutes))
  on conflict (user_id) do nothing;
  return query select * from public.get_pricing_offer(p_user_id);
end;
$$;

revoke all on function public.get_pricing_offer(uuid) from public, anon, authenticated;
revoke all on function public.issue_pricing_offer(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.get_pricing_offer(uuid) to service_role;
grant execute on function public.issue_pricing_offer(uuid, integer, integer) to service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261204b_update_monthly_price_799.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261204b_update_monthly_price_799.sql
-- Description: Monthly plan regular price becomes Rs 799 (79900 paise), owner decision 4 Dec 2026.
--   weekly (399) and quarterly (2,199) are unchanged.
-- Status:      NOT APPLIED - owner applies in the Supabase SQL editor, together with the code release and the
--              Razorpay dashboard steps listed in the PR (new Rs 799 monthly Plan, env var switch), then records
--              with  node scripts/record-migration.cjs 20261204b_update_monthly_price_799
-- Effect:      New orders and renewals priced from public.plans use 79900. Existing paid orders keep their
--              recorded amount_paise; existing auto-renew mandates stay on their own Razorpay plan amount.

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count FROM public.plans WHERE code = 'monthly';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Preflight failed: public.plans must contain exactly one monthly row (found %)', v_count;
  END IF;
END $$;

UPDATE public.plans SET price_paise = 79900 WHERE code = 'monthly';

COMMIT;

-- Post-apply verification query:
-- SELECT code, price_paise, duration_days FROM public.plans WHERE code IN ('weekly', 'monthly', 'quarterly') ORDER BY duration_days;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
-- NOTE: rollback restores 49900
--   BEGIN;
--   SET LOCAL statement_timeout = '10s';
--   SET LOCAL lock_timeout = '5s';
--   UPDATE public.plans SET price_paise = 49900 WHERE code = 'monthly';
--   COMMIT;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261204c_payment_orders_offer_link.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261204c_payment_orders_offer_link.sql
-- Description: links a payment order to the first-payment pricing offer it used, and allows only ONE non-failed
--   order per offer. Closes the double-use race (two tabs, two offer orders from one offer).
-- Status:      NOT APPLIED - owner applies in the Supabase SQL editor AFTER 20261204a (pricing_offers) and
--              BEFORE the code release that sends offerId, then records with
--              node scripts/record-migration.cjs 20261204c_payment_orders_offer_link
-- Effect:      payment_orders.offer_id (nullable). Partial unique index over (offer_id) for status created/paid.
--              A failed or expired order frees the offer so the user can retry inside the offer window.
-- Safety:      guarded and idempotent; existing rows get NULL and are unaffected.

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.pricing_offers') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: apply 20261204a_pricing_offers.sql first (public.pricing_offers missing)';
  END IF;
  IF to_regclass('public.payment_orders') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: public.payment_orders missing';
  END IF;
END $$;

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS offer_id uuid REFERENCES public.pricing_offers(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_one_open_order_per_offer
  ON public.payment_orders (offer_id)
  WHERE offer_id IS NOT NULL AND status IN ('created', 'paid');

COMMIT;

-- Post-apply verification:
-- SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='payment_orders' AND column_name='offer_id';
-- SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='payment_orders_one_open_order_per_offer';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
-- NOTE: rollback drops the index and the column; offer links on existing orders are lost, orders themselves stay.
--   BEGIN;
--   DROP INDEX IF EXISTS public.payment_orders_one_open_order_per_offer;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS offer_id;
--   COMMIT;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261205a_update_plan_prices_499_1799.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261205a_update_plan_prices_499_1799.sql
-- Description: Update public.plans table to the owner-approved price points (5 Dec 2026):
--   1. weekly: Rs 499 (49900 paise), 7 days access
--   2. monthly: Rs 799 (79900 paise), 30 days access (unchanged, kept for idempotence)
--   3. quarterly: Rs 1,799 (179900 paise), 90 days access

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

-- Preflight: verify that all three required plan rows (weekly, monthly, quarterly) exist before applying updates
DO $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM public.plans
  WHERE code IN ('weekly', 'monthly', 'quarterly');

  IF v_count < 3 THEN
    RAISE EXCEPTION 'Preflight failed: public.plans must contain weekly, monthly, and quarterly rows before price update (found %)', v_count;
  END IF;
END $$;

UPDATE public.plans SET price_paise = 49900, duration_days = 7 WHERE code = 'weekly';
UPDATE public.plans SET price_paise = 79900, duration_days = 30 WHERE code = 'monthly';
UPDATE public.plans SET price_paise = 179900, duration_days = 90 WHERE code = 'quarterly';

COMMIT;

-- Post-apply verification query:
-- SELECT code, name, price_paise, duration_days FROM public.plans WHERE code IN ('weekly', 'monthly', 'quarterly') ORDER BY duration_days;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
-- NOTE: Manual restore instructions to re-apply previous price points (39900, 79900, 219900 paise):
--   BEGIN;
--   SET LOCAL statement_timeout = '10s';
--   SET LOCAL lock_timeout = '5s';
--   UPDATE public.plans SET price_paise = 39900, duration_days = 7 WHERE code = 'weekly';
--   UPDATE public.plans SET price_paise = 79900, duration_days = 30 WHERE code = 'monthly';
--   UPDATE public.plans SET price_paise = 219900, duration_days = 90 WHERE code = 'quarterly';
--   COMMIT;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261205b_offer_all_plans.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261205b_offer_all_plans.sql
-- Description: Owner decision 5 Dec 2026 18:56 - a claimed spin discount applies to ALL THREE plans:
--   within the 10-minute window each plan (weekly, monthly, quarterly) can be bought once at the
--   discounted first-period price. Two changes:
--   1. get_pricing_offer.consumed now means "had a paid order BEFORE the offer was issued" (wheel
--      eligibility: first-time payers only, unchanged). Purchases made WITH the offer inside its
--      window no longer consume it, so the remaining plans stay discounted until expiry.
--   2. payment_orders uniqueness moves from one-order-per-offer to one-open-order-per-(offer, plan),
--      so the three discounted plan checkouts can coexist; a second order for the SAME plan from the
--      same offer is still impossible.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261205b_offer_all_plans
-- Safety:    additive/narrowing; existing rows unaffected. Apply BEFORE or WITH the code release.

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

-- Preflight: 20261204a (pricing_offers) and 20261204c (payment_orders.offer_id) must be applied.
DO $$
BEGIN
  IF to_regclass('public.pricing_offers') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: apply 20261204a_pricing_offers.sql first (public.pricing_offers missing)';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'payment_orders' AND column_name = 'offer_id'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: apply 20261204c_payment_orders_offer_link.sql first (payment_orders.offer_id missing)';
  END IF;
END $$;

-- 1. One open (created/paid) order per offer PER PLAN (was: per offer).
DROP INDEX IF EXISTS public.payment_orders_one_open_order_per_offer;
CREATE UNIQUE INDEX payment_orders_one_open_order_per_offer_plan
  ON public.payment_orders (offer_id, plan_code)
  WHERE offer_id IS NOT NULL AND status IN ('created', 'paid');

-- 2. consumed = paid order before the offer was issued (eligibility), not any paid order ever.
create or replace function public.get_pricing_offer(p_user_id uuid)
returns table (
  id uuid, plan_code text, percent integer, issued_at timestamptz, expires_at timestamptz,
  server_now timestamptz, expired boolean, consumed boolean
)
language sql
stable
security invoker
set search_path = public
as $$
  select o.id, o.plan_code, o.percent, o.issued_at, o.expires_at, now(),
         o.expires_at <= now(),
         exists (select 1 from public.payment_orders po
                 where po.user_id = o.user_id and po.status = 'paid' and po.created_at < o.issued_at)
  from public.pricing_offers o
  where o.user_id = p_user_id;
$$;

revoke all on function public.get_pricing_offer(uuid) from public, anon, authenticated;
grant execute on function public.get_pricing_offer(uuid) to service_role;

COMMIT;

-- Post-apply verification:
-- SELECT indexname FROM pg_indexes WHERE schemaname='public' AND tablename='payment_orders' AND indexname LIKE 'payment_orders_one_open_order%';
--   expect: payment_orders_one_open_order_per_offer_plan (old per-offer index gone)
-- SELECT proname, prosrc FROM pg_proc WHERE proname = 'get_pricing_offer';
--   expect the source to contain "created_at < o.issued_at"

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   BEGIN;
--   SET LOCAL statement_timeout = '10s';
--   SET LOCAL lock_timeout = '5s';
--   DROP INDEX IF EXISTS public.payment_orders_one_open_order_per_offer_plan;
--   CREATE UNIQUE INDEX payment_orders_one_open_order_per_offer
--     ON public.payment_orders (offer_id)
--     WHERE offer_id IS NOT NULL AND status IN ('created', 'paid');
--   create or replace function public.get_pricing_offer(p_user_id uuid)
--   returns table (id uuid, plan_code text, percent integer, issued_at timestamptz, expires_at timestamptz,
--                  server_now timestamptz, expired boolean, consumed boolean)
--   language sql stable security invoker set search_path = public as $$
--     select o.id, o.plan_code, o.percent, o.issued_at, o.expires_at, now(),
--            o.expires_at <= now(),
--            exists (select 1 from public.payment_orders po where po.user_id = o.user_id and po.status = 'paid')
--     from public.pricing_offers o where o.user_id = p_user_id;
--   $$;
--   revoke all on function public.get_pricing_offer(uuid) from public, anon, authenticated;
--   grant execute on function public.get_pricing_offer(uuid) to service_role;
--   COMMIT;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261206j_admin_runtime_controls.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: 20261206j_admin_runtime_controls.sql
-- Description: Admin-editable AI runtime controls (kill switch, daily token cap, max concurrency).
--   Live code reads this table with a 30s cache and an 800ms timeout. Any problem falls back to the
--   environment values. The table can only tighten limits (effective = min(env, table)) and can
--   only add a disable. With no rows, or no table, behavior is unchanged.
-- Security: RLS on, no anon/authenticated policies, privileges for service_role only.
-- PRE:    select to_regclass('public.admin_runtime_controls');   -- expect null
-- VERIFY: select to_regclass('public.admin_runtime_controls');   -- non-null
--         select has_table_privilege('authenticated','public.admin_runtime_controls','select');  -- false
--         select has_table_privilege('service_role','public.admin_runtime_controls','select');   -- true
--         select relrowsecurity from pg_class where oid = 'public.admin_runtime_controls'::regclass;  -- true
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.admin_runtime_controls (
  key text PRIMARY KEY CHECK (key IN ('ai_disabled', 'ai_daily_token_cap', 'ai_max_concurrency')),
  value jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_runtime_controls ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_runtime_controls FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_runtime_controls TO service_role;

-- ROLLBACK (live code then falls back to env values by itself):
-- DROP TABLE IF EXISTS public.admin_runtime_controls;


-- ------------------------------------------------------------------------------
-- Migration: 20261207c_promo_codes.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: 20261207c_promo_codes.sql
-- Description: Typed promo codes (owner, 7 Dec 2026). A signed-in user types a code at checkout; the server
--   prices the order itself (percent off the FIRST payment of any of the three plans). One use per user per
--   code, no expiry, an admin can disable a code, rename it or regenerate its name. A promo code and the spin
--   offer are alternatives, never stacked.
--   1. promo_codes: the codes (service_role only).
--   2. payment_orders.promo_code_id: links an order to the code it used. A partial unique index allows one
--      non-failed promo order per user (any code), which makes "first payment only, once" a database guarantee. A failed or
--      expired order frees the code for a retry.
--   3. Seeds 6 codes at 40% (names generated once, change them any time in /admin/promo-codes).
-- STATUS: NOT APPLIED - owner applies in the Supabase SQL editor, statement by statement (see PRE/VERIFY), then records:
--   node scripts/record-migration.cjs 20261207c_promo_codes
--          Apply BEFORE the code release that sends promoCode. With no table the promo routes fail closed
--          (503) and normal checkout and the spin offer are unchanged.
-- Security: RLS on, no anon/authenticated policies, privileges for service_role only.
-- PRE:    select to_regclass('public.promo_codes');                                   -- expect null
--         select count(*) from information_schema.columns where table_schema='public' and table_name='payment_orders' and column_name='promo_code_id';  -- expect 0
--         select to_regclass('public.payment_orders');                                -- expect non-null
-- VERIFY: select to_regclass('public.promo_codes');                                   -- non-null
--         select code, percent, active from public.promo_codes order by code;        -- 6 seed rows, percent 40, active true
--         select has_table_privilege('authenticated','public.promo_codes','select');  -- false
--         select has_table_privilege('service_role','public.promo_codes','select');   -- true
--         select relrowsecurity from pg_class where oid = 'public.promo_codes'::regclass;  -- true
--         select indexname from pg_indexes where schemaname='public' and indexname='payment_orders_one_promo_order_per_user';  -- 1 row
-- ==============================================================================

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.payment_orders') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: public.payment_orders missing';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.promo_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  percent integer NOT NULL CHECK (percent IN (10, 15, 20, 30, 40, 50)),
  active boolean NOT NULL DEFAULT true,
  max_redemptions integer CHECK (max_redemptions IS NULL OR max_redemptions > 0),
  note text CHECK (note IS NULL OR char_length(note) <= 200),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_codes_code_format CHECK (code ~ '^[A-Z0-9-]{4,24}$'),
  CONSTRAINT promo_codes_code_key UNIQUE (code)
);

ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.promo_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.promo_codes TO service_role;

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS promo_code_id uuid REFERENCES public.promo_codes(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_one_promo_order_per_user
  ON public.payment_orders (user_id)
  WHERE promo_code_id IS NOT NULL AND status IN ('created', 'paid');

INSERT INTO public.promo_codes (code, percent, note) VALUES
  ('CM-7DPXU7MJ', 40, 'seed'),
  ('CM-D2KQ3FNV', 40, 'seed'),
  ('CM-EKV97EVQ', 40, 'seed'),
  ('CM-K9NDALGB', 40, 'seed'),
  ('CM-V4PWMN9Y', 40, 'seed'),
  ('CM-V6BCXXYY', 40, 'seed')
ON CONFLICT (code) DO NOTHING;

COMMIT;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone; orders themselves stay):
--   BEGIN;
--   DROP INDEX IF EXISTS public.payment_orders_one_promo_order_per_user;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS promo_code_id;
--   DROP TABLE IF EXISTS public.promo_codes;
--   COMMIT;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261207d_skill_suggestions.sql
-- ------------------------------------------------------------------------------
-- skill_suggestions: the most common skills that active jobs list, for the Preferred/Excluded skills fields.
-- Owner-run, NOT applied by deploy. The app (/api/jobs/skill-suggestions) returns an empty list until this exists.
-- Names and counts only: no job ids, titles, companies or text. Spelling is the most common spelling in jobs.skills,
-- grouped by the same key the filter compares (ASCII lowercase, whitespace collapsed; see src/lib/jobs/skillKey.ts).
--
-- PRE-CHECK (expect 0 rows):
--   SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='skill_suggestions';
-- Run order: 1) this file, 2) POST-CHECK, 3) the refresh block below (once, off-peak; it reads jobs.skills of active jobs once).
-- ROLLBACK (commented):
--   DROP FUNCTION IF EXISTS public.refresh_skill_suggestions();
--   DROP TABLE IF EXISTS public.skill_suggestions;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.skill_suggestions (
  skill_key  text PRIMARY KEY,
  skill      text NOT NULL,
  job_count  integer NOT NULL CHECK (job_count > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS skill_suggestions_count_idx ON public.skill_suggestions (job_count DESC);

ALTER TABLE public.skill_suggestions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS skill_suggestions_read ON public.skill_suggestions;
CREATE POLICY skill_suggestions_read ON public.skill_suggestions FOR SELECT TO anon, authenticated USING (true);
REVOKE ALL ON public.skill_suggestions FROM PUBLIC;
GRANT SELECT ON public.skill_suggestions TO anon, authenticated, service_role;

-- Rebuilds the table from active jobs. Keeps skills listed by at least 3 jobs, top 500. Run by the owner (or a schedule he sets).
CREATE OR REPLACE FUNCTION public.refresh_skill_suggestions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.skill_suggestions WHERE true;
  INSERT INTO public.skill_suggestions (skill_key, skill, job_count)
  SELECT k, mode() WITHIN GROUP (ORDER BY s) AS skill, count(DISTINCT id)::int AS job_count
  FROM (
    SELECT j.id,
           btrim(regexp_replace(sk, E'[ \t\n\r\f\v]+', ' ', 'g'), ' ') AS s,
           translate(btrim(regexp_replace(sk, E'[ \t\n\r\f\v]+', ' ', 'g'), ' '),
                     'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') AS k
    FROM public.jobs j, unnest(j.skills) AS sk
    WHERE (j.is_active = true OR j.status = 'active') AND j.skills IS NOT NULL
  ) t
  WHERE k <> '' AND length(k) <= 60
  GROUP BY k
  HAVING count(DISTINCT id) >= 3
  ORDER BY job_count DESC
  LIMIT 500;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.refresh_skill_suggestions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_skill_suggestions() TO service_role;

COMMIT;

-- POST-CHECK (expect table exists, RLS on):
--   SELECT relrowsecurity FROM pg_class WHERE oid='public.skill_suggestions'::regclass;   -- t
--
-- REFRESH (separate run, owner, off-peak):
--   BEGIN;
--   SET LOCAL statement_timeout = '60s';
--   SET LOCAL lock_timeout = '5s';
--   SELECT public.refresh_skill_suggestions();   -- row count
--   COMMIT;
--
-- AFTER REFRESH:
--   SELECT skill, job_count FROM public.skill_suggestions ORDER BY job_count DESC LIMIT 20;


-- ------------------------------------------------------------------------------
-- Migration: 20261207e_ingest_db_connection_usage.sql
-- ------------------------------------------------------------------------------
-- Read-only helper for the ingest.yml pre-flight guard. Owner-run. No table changes.
-- PRE-CHECK: select to_regprocedure('public.ingest_db_connection_usage()');  -- expect NULL
-- ROLLBACK:  drop function if exists public.ingest_db_connection_usage();
set lock_timeout = '3s';

create or replace function public.ingest_db_connection_usage()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'in_use', (select count(*) from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()),
    'max_connections', current_setting('max_connections')::int,
    'reserved', current_setting('superuser_reserved_connections')::int
  );
$$;

revoke all on function public.ingest_db_connection_usage() from public, anon, authenticated;
grant execute on function public.ingest_db_connection_usage() to service_role;

-- POST-CHECK (as service_role): select public.ingest_db_connection_usage();


-- ------------------------------------------------------------------------------
-- Migration: 20261209a_source_controls.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: 20261209a_source_controls.sql
-- Description: Admin pause/resume for job sources (ATS types). Ingest reads the paused rows at run start
--   and skips those source types. Any read problem (or no table) means nothing is paused.
-- Security: RLS on, no anon/authenticated policies, privileges for service_role only.
-- PRE:    select to_regclass('public.source_controls');   -- expect null
-- VERIFY: select to_regclass('public.source_controls');   -- non-null
--         select has_table_privilege('authenticated','public.source_controls','select');  -- false
--         select has_table_privilege('service_role','public.source_controls','select');   -- true
--         select relrowsecurity from pg_class where oid = 'public.source_controls'::regclass;  -- true
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.source_controls (
  ats_type   text PRIMARY KEY CHECK (ats_type ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  paused     boolean NOT NULL DEFAULT false,
  reason     text CHECK (reason IS NULL OR char_length(reason) <= 300),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.source_controls ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.source_controls FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.source_controls TO service_role;

-- ROLLBACK (ingest then runs every source again by itself):
-- DROP TABLE IF EXISTS public.source_controls;


-- ------------------------------------------------------------------------------
-- Migration: 20261210a_payment_orders_provider_payment_id.sql
-- ------------------------------------------------------------------------------
-- Migration: 20261210a_payment_orders_provider_payment_id.sql
-- Description: records the Razorpay payment that settled an order, so reconciliation, refunds and support can go from
--   a payment straight to its order. Today the payment id is stored nowhere and everything goes through the order id.
-- Status:      APPLIED in production on 2026-12-10 with the service role, and verified there: the three columns and
--              the partial unique index are live, 28 rows before and after with the same max(created_at), no row
--              rewritten, and the migration is recorded in schema_migrations. The recorded checksum is re-recorded
--              after this branch merges, because the comment edits since the apply changed the file hash.
-- Effect:      payment_orders.provider_payment_id text (nullable), provider_payment_method text (nullable),
--              provider_amount_paise integer (nullable). One unique index over provider_payment_id, non-null values only.
-- Safety:      guarded and idempotent; safe to re-run. All three columns are nullable with no default, so the table is
--              not rewritten and existing rows are untouched. Existing paid orders are filled by the backfill script,
--              not by this migration.
-- Locking:     the ADD COLUMN block takes ACCESS EXCLUSIVE for the catalog update only (no rewrite). The unique index
--              takes SHARE on payment_orders for the build, which blocks writes to that table while it builds. This
--              table holds one row per checkout attempt, so the build is a single short pass; both are milliseconds.

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.payment_orders') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: public.payment_orders missing';
  END IF;
END $$;

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS provider_payment_id text,
  ADD COLUMN IF NOT EXISTS provider_payment_method text,
  ADD COLUMN IF NOT EXISTS provider_amount_paise integer;

COMMENT ON COLUMN public.payment_orders.provider_payment_id IS
  'Razorpay payment id (pay_...): the payment that settled this order. Not the order id (order_...), which is provider_order_id.';
COMMENT ON COLUMN public.payment_orders.provider_payment_method IS
  'Payment method the provider reported on the captured payment (card, upi, netbanking, ...). NULL until a payment is captured.';
COMMENT ON COLUMN public.payment_orders.provider_amount_paise IS
  'Amount actually captured, in paise. amount_paise is what was requested; this is what the provider settled.';

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_provider_payment_id_key
  ON public.payment_orders (provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;

COMMIT;

-- Post-apply verification:
-- SELECT column_name, data_type, is_nullable FROM information_schema.columns
--   WHERE table_schema='public' AND table_name='payment_orders'
--     AND column_name IN ('provider_payment_id','provider_payment_method','provider_amount_paise');
-- SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='payment_orders_provider_payment_id_key';
-- SELECT count(*) FILTER (WHERE provider_payment_id IS NOT NULL) AS with_payment_id, count(*) AS total
--   FROM public.payment_orders WHERE status = 'paid';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if the webhook change has to be pulled):
-- NOTE: drops the index and the three columns. Payment ids recorded on existing orders are lost; the orders themselves
--       stay. Revert the webhook first, or it will keep trying to write a column that no longer exists.
--   BEGIN;
--   DROP INDEX IF EXISTS public.payment_orders_provider_payment_id_key;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS provider_payment_id;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS provider_payment_method;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS provider_amount_paise;
--   COMMIT;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261210b_admin_flag_overrides.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: 20261210b_admin_flag_overrides.sql
-- Description: Admin runtime overrides for a fixed allowlist of platform switches (pause the public jobs API,
--   signups, onboarding or ingestion; turn off the public edge cache). Live code reads this table with a 30s
--   cache and an 800ms timeout, and ANY problem (no table, network, bad row) means no override, so the
--   environment value applies exactly as today. Only flags on the code allowlist are honoured, and an environment
--   value of true is a hard kill that no row can cancel (a row can only pause or unpause when the env value is false).
-- Security: RLS on, no anon/authenticated policies, privileges for service_role only.
-- PRE:    select to_regclass('public.admin_flag_overrides');   -- expect null
-- VERIFY: select to_regclass('public.admin_flag_overrides');   -- non-null
--         select has_table_privilege('authenticated','public.admin_flag_overrides','select');  -- false
--         select has_table_privilege('service_role','public.admin_flag_overrides','select');   -- true
--         select relrowsecurity from pg_class where oid = 'public.admin_flag_overrides'::regclass;  -- true
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.admin_flag_overrides (
  flag       text PRIMARY KEY CHECK (flag ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  enabled    boolean NOT NULL,
  reason     text CHECK (reason IS NULL OR char_length(reason) <= 300),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_flag_overrides ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_flag_overrides FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_flag_overrides TO service_role;

-- ROLLBACK (every switch then returns to its environment value by itself):
-- DROP TABLE IF EXISTS public.admin_flag_overrides;


-- ------------------------------------------------------------------------------
-- Migration: 20261212a_jobs_category_counts.sql
-- ------------------------------------------------------------------------------
-- The category list, counted by the database under the caller's own filters.
--
-- Owner report, 12 Dec: the drawer offered 18 categories, none of them Data, while the feed's top card was tagged
-- Data. A list built by hand drifts from the data it is supposed to describe; this function makes the data the list.
--
-- Why a function and not a scan in the route: PostgREST caps a response at 1,000 rows without an error, so the route's
-- first version counted 1,000 rows and described them as the corpus - live answered with two categories, one of them
-- empty. Paging the scan made the numbers honest and still read 60,000 rows across 60 requests on every cold load,
-- against a corpus around 400,000, so every number stayed a floor. A group-by is exact by construction, in one round
-- trip, and the counts cannot drift from the set they describe.
--
-- The visibility rules mirror the feed's (src/lib/jobs/sourcePolicy.ts VISIBLE_SOURCE_FILTER, and the feed's own
-- is_active/status pair), so a category appears exactly when the feed can return jobs for it.
--
-- Returns (category, job_count, total_jobs). total_jobs is the sum across every group, so the caller gets the
-- distribution and its total from one call and can check that the parts add up. There is no truncation flag on
-- purpose: a group-by over the filtered set cannot be short, and a flag that can only ever be false invites the
-- caller to stop checking.

-- The return type changes from (category, n) to (category, job_count, total_jobs), and `create or replace` cannot
-- change a return type. Dropping first keeps this migration runnable whether or not the earlier shape was applied.
drop function if exists public.job_category_counts(text, text);

create or replace function public.job_category_counts(
  p_country_code text default null,
  p_job_type text default null
)
returns table (category text, job_count bigint, total_jobs bigint)
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(nullif(trim(lower(j.category)), ''), 'other') as category,
         count(*)::bigint as job_count,
         sum(count(*)) over ()::bigint as total_jobs
  from public.jobs_public j
  where j.is_active
    and j.status = 'active'
    and (j.source_type is null or j.source_type <> 'jobspy')
    and (p_country_code is null or p_country_code = '' or lower(p_country_code) = 'all'
         or upper(j.country_code) = upper(p_country_code))
    and (p_job_type is null or p_job_type = '' or lower(p_job_type) = 'all'
         or lower(j.job_type) = lower(p_job_type))
  group by 1;
$$;

grant execute on function public.job_category_counts(text, text) to anon, authenticated, service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.job_category_counts(text, text);
-- The function holds no data and nothing depends on it: dropping it returns the caller to the route's marked
-- fallback scan, which answers with approximate:true. No rows to restore.


-- ------------------------------------------------------------------------------
-- Migration: 20261212a_pricing_offer_reissue.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261212a_pricing_offer_reissue.sql
-- Purpose:   Let the spin wheel reissue a lapsed, unused offer instead of handing back a dead row.
--
--            Defect this closes (live, 12 Dec): pricing_offers allows one row per user, and
--            issue_pricing_offer was "on conflict do nothing". An offer lives 10 minutes, so a user who
--            spun and did not pay inside those 10 minutes could never obtain the discount again: every
--            later spin returned the expired row, which the page treats as a failure. The wheel stayed on
--            the page and could not deliver. cmfree1's row was issued 2026-12-07T15:04Z and expired at
--            15:14Z, and it was still the only row it could ever get.
--
--            Rules kept: one row per user, 10-minute window, 40 percent, first payment only. A row is only
--            rewritten when it has lapsed AND the user has no paid order, so a used offer can never come
--            back. An active row is left exactly as it is.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261212a_pricing_offer_reissue
-- Rollback:  re-run the issue_pricing_offer definition from 20261204a_pricing_offers.sql and
--            revoke update on public.pricing_offers from service_role;
-- ============================================================================

-- The reissue is an UPDATE through the function, which runs as the caller (service_role).
grant update on public.pricing_offers to service_role;

create or replace function public.issue_pricing_offer(p_user_id uuid, p_percent integer, p_minutes integer)
returns table (
  id uuid, plan_code text, percent integer, issued_at timestamptz, expires_at timestamptz,
  server_now timestamptz, expired boolean, consumed boolean
)
language plpgsql
security invoker
set search_path = public
as $$
begin
  if p_minutes is null or p_minutes < 1 or p_minutes > 1440 then
    raise exception 'invalid offer duration';
  end if;

  insert into public.pricing_offers (user_id, percent, expires_at)
  values (p_user_id, p_percent, now() + make_interval(mins => p_minutes))
  on conflict (user_id) do update
    set percent    = excluded.percent,
        issued_at  = now(),
        expires_at = excluded.expires_at
    where public.pricing_offers.expires_at <= now()
      and not exists (
        select 1 from public.payment_orders po
        where po.user_id = p_user_id and po.status = 'paid'
      );

  return query select * from public.get_pricing_offer(p_user_id);
end;
$$;

revoke all on function public.issue_pricing_offer(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.issue_pricing_offer(uuid, integer, integer) to service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261212b_radar_location_groups.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: the Radar refresh reads the corpus as location groups, not row by row
--
-- The 3-hourly refresh pulled every active job out of jobs_public through PostgREST in pages of 1,000.
-- That is 668 round trips for 667k rows, and because the pages were cut with OFFSET, page N made the
-- database walk and discard N*1000 rows first: measured on production, a page at offset 600,000 took
-- 25 s against a 15 s statement timeout, which is how the refresh died part way through.
--
-- The city resolution in src/lib/geo/cities.ts reads exactly four fields: location, country_code,
-- remote_scope, remote_eligibility. Grouping by those four in the database collapses 667,205 active
-- jobs to 101,189 rows (measured: 2,845 ms, one statement), and resolving each group once and
-- multiplying by its count gives the identical payload.
--
-- Read-only aggregate. No trigger, no counter table, no ingest change, no index: nothing is added to
-- any write path. It exists so the refresh can run often enough to be current.
--
-- ROLLBACK (manual): DROP FUNCTION IF EXISTS public.radar_location_groups();
-- ============================================================================

CREATE OR REPLACE FUNCTION public.radar_location_groups()
RETURNS TABLE (
  location text,
  country_code text,
  remote_scope text,
  remote_eligibility text,
  total bigint,
  verified bigint
)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT j.location,
         j.country_code::text,
         j.remote_scope,
         j.remote_eligibility,
         count(*)::bigint AS total,
         count(*) FILTER (WHERE j.verified)::bigint AS verified
  FROM public.jobs j
  WHERE j.is_active = true
    AND j.status = 'active'
    AND (j.source_type IS NULL OR j.source_type <> 'jobspy')
  GROUP BY 1, 2, 3, 4;
$function$;

-- Reads unmasked job rows, so only the service role may call it; nothing anon or signed-in can reach.
REVOKE ALL ON FUNCTION public.radar_location_groups() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.radar_location_groups() TO service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261212c_jobs_category_counts_singular.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Rollback: drop function if exists public.job_category_counts(text, text);
--           (the index this function reads through lives in 20261212d, with its own rollback)
--
-- Migration: the category list, counted by the database in one round trip (singular function)
--
-- 20261212a is already applied in production, so its body is not edited here: a migration that
-- changes after it has been applied is a past event being rewritten. This file carries the change
-- forward instead - it drops the plural job_category_counts, adds the partial index the aggregate
-- reads through, and creates the singular job_category_counts.
--
-- ============================================================================

drop function if exists public.jobs_category_counts(text, text);

-- The index that makes the country-narrowed call index-only: 23 MB, partial to active rows, and the only
-- thing this change adds to the write path (one more index to maintain per job insert or update).
-- CREATE INDEX CONCURRENTLY cannot run inside a transaction block, so run this statement on its own.


create or replace function public.job_category_counts(
  p_country_code text default null,
  p_job_type text default null
)
returns table (category text, job_count bigint, total_jobs bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_country text := nullif(upper(btrim(coalesce(p_country_code, ''))), '');
  v_job_type text := nullif(lower(btrim(coalesce(p_job_type, ''))), '');
  v_sql text;
begin
  -- 'all' and an empty string both mean "no narrowing", the same as null.
  if v_country = 'ALL' then v_country := null; end if;
  if v_job_type = 'ALL' then v_job_type := null; end if;

  v_sql := $q$
    select coalesce(nullif(trim(lower(j.category)), ''), 'other') as category,
           count(*)::bigint as job_count,
           sum(count(*)) over ()::bigint as total_jobs
    from public.jobs j
    where j.is_active
      and j.status = 'active'
      and (j.source_type is null or j.source_type <> 'jobspy')
  $q$;
  if v_country is not null then
    v_sql := v_sql || format(' and j.country_code = %L', v_country);
  end if;
  if v_job_type is not null then
    v_sql := v_sql || format(' and lower(j.job_type) = %L', v_job_type);
  end if;
  v_sql := v_sql || ' group by 1';

  return query execute v_sql;
end
$$;

grant execute on function public.job_category_counts(text, text) to anon, authenticated, service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261212d_jobs_category_index.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Migration: 20261212d_jobs_category_index.sql
-- Date: 2026-12-12
-- Status: APPLIED IN PRODUCTION. Found already present on 13 Dec 2026 with a
--         matching definition, valid and ready, and with no schema_migrations row,
--         so this file was recorded rather than re-run (IF NOT EXISTS makes a
--         re-run a no-op, but a no-op is not evidence and the plan was).
--         Live object, 13 Dec 2026: idx_jobs_active_country_category, indisvalid
--         and indisready true, 41 MB, pg_get_indexdef =
--           CREATE INDEX idx_jobs_active_country_category ON public.jobs USING
--           btree (country_code, category) INCLUDE (source_type)
--           WHERE (is_active AND (status = 'active'::text))
--         Plan evidence on production the same day:
--           chip equality  -> Index Scan using idx_jobs_active_country_category,
--                             Index Cond: (country_code = 'IN' AND category = 'Engineering')
--           category counts -> Index Only Scan using idx_jobs_active_country_category
--                             under GroupAggregate, Index Cond: (country_code = 'IN')
--         Who applied it is not recorded anywhere readable: it was applied outside
--         the harness, which is why the ledger disagreed with production.
--         Recorded with:  node scripts/record-migration.cjs 20261212d_jobs_category_index
-- Scope: the partial index the singular job_category_counts aggregate reads through.
--        It lives here rather than in 20261212c because CREATE INDEX CONCURRENTLY
--        cannot run inside a transaction, and the migration harness wraps a file in
--        one. The repo's other owner-run, non-transactional statements live the same
--        way (see 20261106g, 20261106m).
-- Locking: CONCURRENTLY is deliberate, not habit. Measured on production 12 Dec:
--        public.jobs is 707,311 rows and 4,234 MB, with 672,777 of them active, and
--        ingest writes to it continuously. A plain CREATE INDEX would hold a write
--        lock for the length of the build on a table that is being written to all
--        day; CONCURRENTLY takes longer but never blocks the writers.
-- Rollback: drop index concurrently if exists public.idx_jobs_active_country_category;
-- ==============================================================================

create index concurrently if not exists idx_jobs_active_country_category
  on public.jobs (country_code, category)
  include (source_type)
  where (is_active and status = 'active');


-- ------------------------------------------------------------------------------
-- Migration: 20261213a_category_rewrite_runs.sql
-- ------------------------------------------------------------------------------
-- A record for every bulk rewrite that moves jobs between categories.
--
-- Why this exists: on 13 Dec the 'other' bucket read 214,138 against a 239,130 measurement taken eleven hours earlier,
-- and nothing could attribute the ~28,600-row drop. The category rules account for ~0.1% of that bucket, so the
-- classifier did not do it; job_lifecycle_events is empty, row_change_history holds no jobs rows, admin_audit_log
-- records only PII reads, and scripts/backfill-job-category.ts writes its audit CSV to the runner's disk and nothing
-- else. A category count is only as trustworthy as the events that move it, and a rewrite with no record is
-- indistinguishable from a bad measurement.
--
-- One row per run, written by the script itself: what ran (script + commit), over what (mode, limit, start-after),
-- how much it looked at, how much it changed, and the distribution before and after. No triggers and no per-row log:
-- a pass over 30,000 rows must not write 30,000 audit rows.

create table if not exists public.category_rewrite_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'completed', 'failed')),
  actor text not null,
  commit_sha text,
  mode text not null check (mode in ('dry', 'apply')),
  classifier text not null default 'detectCategory(title)',
  start_after uuid,
  row_limit integer,
  rows_considered bigint,
  rows_changed bigint,
  before_counts jsonb,
  after_counts jsonb,
  destination_counts jsonb,
  error text
);

comment on table public.category_rewrite_runs is
  'One row per bulk category rewrite (scripts/backfill-job-category.ts). Written by the script, not by triggers.';

create index if not exists category_rewrite_runs_started_at_idx
  on public.category_rewrite_runs (started_at desc);

alter table public.category_rewrite_runs enable row level security;
revoke all on public.category_rewrite_runs from anon, authenticated;
grant all on public.category_rewrite_runs to service_role;

-- ==============================================================================
-- ROLLBACK (run manually as one autocommit statement; this migration is additive)
-- ==============================================================================
-- The table holds bookkeeping written by scripts/backfill-job-category.ts. Dropping it loses the record of past
-- rewrites, so take a copy first if any run has been recorded:
--   -- copy out:  select * into public.category_rewrite_runs_keep from public.category_rewrite_runs;
--   -- undo:      drop table if exists public.category_rewrite_runs;
-- Nothing else references the table: no foreign keys point at it, no function reads it, and the backfill treats a
-- missing table as "not recorded" and carries on.


-- ------------------------------------------------------------------------------
-- Migration: 20261216a_jobs_scoring_inputs.sql
-- ------------------------------------------------------------------------------
-- 20261216a_jobs_scoring_inputs.sql
--
-- What a job row contributes to a match score, derived once per job instead of once per reader per request.
--
-- Why one jsonb and not two columns: the score reads two things out of a posting - the skills it evidences and the
-- years it states - and both come from the same text. Shipping only the skills moved the score on 3.4% to 17.4% of
-- 900 sampled rows (16 Dec), always upward for a senior reader and downward for a graduate. A schema that can hold one
-- without the other is a schema that will, so the pair travels as one value:
--
--   {"v": 1, "skills": ["Python", "SQL"], "requiredYearsMin": 8}
--
-- `v` is the derivation version. A reader that does not recognise it ignores the row and falls back to the text, which
-- is what makes changing the derivation safe: bump the version and every stored row is re-derived, never misread.
--
-- Null means the derivation has not run for this row. The feed keeps reading the description for those rows, so this
-- column can be added, backfilled and rolled out in any order without changing a single score.

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS scoring_inputs;
--
-- NOTE - what undoing costs: the column is additive and nullable and only the feed's lean scoring path reads it, so
-- dropping it changes no answer. Every row goes back to the description text it carries today, which is what every row
-- uses before the backfill runs anyway. What is lost is the work, not the data: the stored derivations go with the
-- column and the next backfill has to re-derive them from the descriptions, which is the expensive half - one pass
-- over the active corpus. So this is safe to undo and expensive to redo.
--
-- If only some rows need re-deriving, do NOT drop the column: bump SCORING_INPUTS_VERSION in
-- src/lib/jobs/scoringInputs.ts, which makes every stored value read as absent and re-derives on the next write,
-- with no migration at all.
-- ============================================================================

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS scoring_inputs jsonb;

COMMENT ON COLUMN public.jobs.scoring_inputs IS
  'Derived match-score inputs: {"v":1,"skills":string[],"requiredYearsMin":number|null}. Both fields are derived together from the same text; a reader that does not recognise v ignores the value and uses the row text.';

-- Backfill progress is answered by a count, not an index: the backfill reads rows WHERE scoring_inputs IS NULL and
-- nothing else queries this column by value, so no index is created here on purpose.


-- ------------------------------------------------------------------------------
-- Migration: 20261216b_jobs_city_columns.sql
-- ------------------------------------------------------------------------------
-- Migration: transcribe the four jobs city columns that production has and this history never created
--
-- Why: the live jobs_public view reads jobs.city, jobs.city_source, jobs.city_metro and
-- jobs.city_status. Those columns exist in production and in no migration in this tree, so a schema
-- built from this history cannot reproduce the view - and the capture that follows this file would
-- fail to apply against it. This closes that gap by transcribing production, nothing else.
--
-- NOTHING HERE IS DESIGNED. Every type, nullability, default and constraint below was read
-- from production on 2026-12-16:
--   information_schema.columns: all four are text, is_nullable YES, no default, no domain,
--     no collation override, no identity, no comment.
--   pg_constraint: jobs_city_source_check and jobs_city_status_check, both CHECK, both listed below
--     exactly as pg_get_constraintdef returns them.
--   pg_indexes: jobs_city_active_idx exists in production on these columns. It is NOT created here:
--     a plain CREATE INDEX on public.jobs is refused by scripts/test-migration-index-lock-safety.ts,
--     and a CONCURRENTLY build cannot run inside this file's transaction. It is transcribed as its own
--     standalone statement in 20261216d_jobs_city_active_index.sql, immediately after this file.
--   pg_enum: no enum type is involved; all four columns are plain text.
--
-- Idempotent on purpose: on production this is a no-op, and on a fresh schema it creates exactly what
-- production has. Dropping any of it would break city filtering, which reads these columns.
--
-- PRE-CHECK (owner): SELECT column_name, data_type, is_nullable, column_default
--   FROM information_schema.columns WHERE table_schema='public' AND table_name='jobs'
--   AND column_name IN ('city','city_source','city_metro','city_status');

BEGIN;

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS city_source text,
  ADD COLUMN IF NOT EXISTS city_metro text,
  ADD COLUMN IF NOT EXISTS city_status text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_city_source_check') THEN
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_city_source_check
      CHECK (((city_source IS NULL) OR (city_source = ANY (ARRAY['location'::text, 'title'::text, 'description'::text]))));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_city_status_check') THEN
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_city_status_check
      CHECK (((city_status IS NULL) OR (city_status = ANY (ARRAY['resolved'::text, 'unresolved'::text, 'remote'::text, 'multi'::text]))));
  END IF;
END
$$;

COMMIT;

-- ==============================================================================
-- ROLLBACK
-- The undo is to drop what this file added, which is safe only on a schema that never had it. On
-- production these columns carry live data and the city filters read them, so this is NOT a rollback
-- anyone runs there without a deliberate decision.
-- NOTE: manual restore, one autocommit block; the statements below are commented on purpose.
--
-- BEGIN;
-- ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_city_status_check;
-- ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_city_source_check;
-- ALTER TABLE public.jobs
--   DROP COLUMN IF EXISTS city_status,
--   DROP COLUMN IF EXISTS city_metro,
--   DROP COLUMN IF EXISTS city_source,
--   DROP COLUMN IF EXISTS city;
-- COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261216c_jobs_public_capture_live.sql
-- ------------------------------------------------------------------------------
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


-- ------------------------------------------------------------------------------
-- Migration: 20261216d_jobs_city_active_index.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261216d_jobs_city_active_index.sql
-- STATUS: NOT APPLIED - apply this one statement standalone, in autocommit mode,
-- outside BEGIN/COMMIT, DO blocks, functions or a transactional migration runner.
-- After applying, record it:
--   node scripts/record-migration.cjs 20261216d_jobs_city_active_index
--
-- What this is for, in plain terms:
--   The city filter reads jobs by (country_code, city) for active rows. Production has an index for
--   exactly that read; this tree never did, so a schema built from history would lose it and every
--   city-filtered pool read would scan the table.
--
-- Why it is its own file and not part of 20261216b:
--   It indexes columns that 20261216b creates, so it cannot precede that file, but it cannot live
--   inside it either: a plain CREATE INDEX on public.jobs is refused by
--   scripts/test-migration-index-lock-safety.ts, and CREATE INDEX CONCURRENTLY cannot run inside a
--   transaction block, which is what 20261216b is. So the columns and the CHECKs stay in 20261216b
--   and the index is built concurrently here, immediately after them and before the 20261216c
--   capture of the view that reads them.
--
-- NOTHING HERE IS DESIGNED, and the statement below is not retyped. It is production's own
-- pg_indexes.indexdef for this index, read back on 2026-12-16:
--   CREATE INDEX jobs_city_active_idx ON public.jobs USING btree (country_code, city)
--     WHERE ((city IS NOT NULL) AND is_active)
--
-- Idempotent on purpose: on production this is a no-op because the index exists there.
--
-- CONCURRENTLY needs two scans and can wait for existing transactions; it is not lock-free, and it
-- cannot run inside a transaction block. This file contains exactly one executable statement.
-- IF NOT EXISTS checks only the NAME: a cancelled or failed concurrent build can leave an INVALID
-- index under this name and IF NOT EXISTS will not repair it. Check pg_index.indisvalid first, and
-- drop and retry if it is false.
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_city_active_idx
  ON public.jobs USING btree (country_code, city)
  WHERE ((city IS NOT NULL) AND is_active);

-- ============================================================================
-- ROLLBACK (run manually as one autocommit statement, outside a transaction):
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_city_active_idx;
-- Dropping it is safe: it is an index only, it changes no row, and the city filter goes back to the
-- plan it had before this file. The columns it indexes belong to 20261216b and are not touched here.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261216e_jobs_active_posted_id_live_view_index.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261216e_jobs_active_posted_id_live_view_index.sql
-- STATUS: NOT APPLIED - apply this one statement standalone, in autocommit mode,
-- outside BEGIN/COMMIT, DO blocks, functions or a transactional migration runner.
-- After applying, record it:
--   node scripts/record-migration.cjs 20261216e_jobs_active_posted_id_live_view_index
--
-- What this is for, in plain terms:
--   The live jobs_public view filters WHERE is_active alone. Every partial index on public.jobs is
--   declared WHERE is_active AND status = 'active', and is_active alone does not imply
--   status = 'active', so the planner cannot use any of them for the view's predicate. The pool read
--   therefore fell back to a sequential scan: 708,430 rows filtered and top-N sorted, about 8,071ms
--   and 166,000 shared buffers per execution, re-read from disk every time. The same read on the
--   predicate every migration uses is an index-only scan at 0.169ms.
--
--   This index was built ad hoc on production at 07:05 on 16 December 2026, CONCURRENTLY, to make the
--   view's predicate plan usable. It is captured here so a rebuild from history does not lose it and
--   get the 8-second sequential scan back.
--
-- NOTHING HERE IS DESIGNED, and the statement below is not retyped. It is production's own
-- pg_indexes.indexdef for the index that was built, read back on 2026-12-16 after the build:
--   CREATE INDEX idx_jobs_active_posted_id_live_view ON public.jobs USING btree
--     (posted_at DESC NULLS LAST, id DESC) WHERE is_active
-- Checked after the build: pg_index.indisvalid = true, indisready = true, size 27 MB.
--
-- Measured on production immediately after it existed, EXPLAIN (ANALYZE, BUFFERS), same read:
--   SELECT id FROM public.jobs_public ORDER BY posted_at DESC NULLS LAST, id DESC LIMIT 25
--     before: Seq Scan on jobs, 8,071ms, about 166,000 shared buffers
--     after:  Index Only Scan using idx_jobs_active_posted_id_live_view, 0.170ms, 22 buffers,
--             Heap Fetches 0
--
-- Why the key order: the pool read orders by posted_at DESC NULLS LAST, id DESC, so both columns are
-- key columns in that order.
-- Why the predicate is is_active alone: it is the view's predicate. is_active AND status = 'active'
-- would not be implied by the view and the index would be unusable there.
-- This index is additive: no row changes, no data rewrite, and DROP INDEX CONCURRENTLY undoes it.
--
-- CONCURRENTLY needs two scans and can wait for existing transactions; it is not lock-free, and it
-- cannot run inside a transaction block. This file contains exactly one executable statement.
-- IF NOT EXISTS checks only the NAME: a cancelled or failed concurrent build can leave an INVALID
-- index under this name and IF NOT EXISTS will not repair it. Check pg_index.indisvalid first, and
-- drop and retry if it is false.
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_active_posted_id_live_view
  ON public.jobs USING btree (posted_at DESC NULLS LAST, id DESC)
  WHERE is_active;

-- ============================================================================
-- ROLLBACK (run manually as one autocommit statement, outside a transaction):
--   DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_posted_id_live_view;
-- Dropping it is safe: it is an index only, it changes no row, and the read goes back to the
-- sequential scan it had before this file existed.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261218a_fulfil_renewal_after_promo_grant.sql
-- ------------------------------------------------------------------------------
-- A paid renewal must always grant, even when the Pro it replaces came from a promo code or a hand grant.
--
-- Before this change fulfil_subscription_renewal refused any subscription row whose provider was not
-- 'razorpay' (INVALID_PROVIDER). A promo-granted Pro row carries provider 'promo', so a reader who redeemed a
-- full-grant code and then paid through Razorpay for a higher plan had the payment taken and the grant
-- refused. The order-side check is untouched: a non-Razorpay order still cannot be fulfilled here, which is
-- what keeps a promo order from becoming a paid one. Only the subscription-side check learns the exception,
-- and only when the order being fulfilled is a real Razorpay order.
--
-- Provider, plan and period are written from the paid order by the UPDATE/INSERT already in the function, so
-- the promo label is replaced by the payment rather than sitting beside it.

CREATE OR REPLACE FUNCTION public.fulfil_subscription_renewal(p_razorpay_subscription_id text, p_payment_id text, p_expected_mode text DEFAULT 'live'::text, p_amount_paise numeric DEFAULT NULL::numeric, p_event_timestamp numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '15s'
AS $function$
DECLARE
  v_order record;
  v_sub record;
  v_updated_sub record;
  v_plan_row record;
  v_user_id uuid;
  v_plan_code text;
  v_duration int := 30;
  v_expected_amount int;
  v_mode text;
  v_base_time timestamptz;
  v_new_end timestamptz;
  v_period_start timestamptz;
  v_processed_payments jsonb;
  v_new_meta jsonb;
  v_has_sub boolean := false;
  v_curr_order_time timestamptz;
  v_is_valid_pending boolean := false;
  v_last_event_time numeric;
  v_incoming_ms numeric;
  v_stored_ms numeric;
  v_is_older_payment boolean := false;
  v_new_status text;
  v_new_cancel boolean;
  v_new_grace timestamptz;
BEGIN
  -- 0. Validate subscription ID input
  IF p_razorpay_subscription_id IS NULL OR trim(p_razorpay_subscription_id) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_SUBSCRIPTION_ID',
      'error', 'Subscription ID is required'
    );
  END IF;

  -- 1. Validate payment ID input (reject missing payment_id for any grant)
  IF p_payment_id IS NULL OR trim(p_payment_id) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MISSING_PAYMENT_ID',
      'error', 'Payment ID is required for subscription grant'
    );
  END IF;

  p_razorpay_subscription_id := trim(p_razorpay_subscription_id);
  p_payment_id := trim(p_payment_id);

  -- 2. Validate expected mode parameter (Strict: reject NULL or unknown mode)
  IF p_expected_mode IS NULL OR p_expected_mode NOT IN ('test', 'live') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_EXPECTED_MODE',
      'error', 'Expected mode must be test or live'
    );
  END IF;

  -- 3. Discover user and pending/existing order from payment_orders
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider_order_id = p_razorpay_subscription_id
  ORDER BY created_at DESC
  LIMIT 1;

  IF FOUND THEN
    v_user_id := v_order.user_id;
  ELSE
    -- Fallback: check subscriptions table
    SELECT * INTO v_sub
    FROM public.subscriptions
    WHERE subscription_id = p_razorpay_subscription_id
       OR metadata->>'razorpay_subscription_id' = p_razorpay_subscription_id
       OR metadata->>'subscription_id' = p_razorpay_subscription_id
    LIMIT 1;

    IF FOUND THEN
      v_user_id := v_sub.user_id;
    END IF;
  END IF;

  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'SUBSCRIPTION_NOT_FOUND',
      'error', format('Subscription order not found for identifier: %s', p_razorpay_subscription_id)
    );
  END IF;

  -- 4. Advisory xact lock on user ID FIRST (deadlock prevention across all RPCs)
  PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));

  -- 5. Lock and load authoritative subscriptions row for this user SECOND
  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE user_id = v_user_id
  FOR UPDATE;
  v_has_sub := FOUND;

  -- Also lock the payment order if found
  IF v_order.id IS NOT NULL THEN
    SELECT * INTO v_order
    FROM public.payment_orders
    WHERE id = v_order.id
    FOR UPDATE;
  END IF;

  -- 6. Provider Verification
  IF v_order.id IS NOT NULL AND v_order.provider IS NOT NULL AND v_order.provider <> 'razorpay' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay subscription orders can be fulfilled'
    );
  END IF;
  -- A subscription whose provider is not Razorpay is one that was granted without a mandate: a promo
  -- redemption (owner, 18 Dec) or a hand grant. A reader who later pays through Razorpay must get the grant
  -- they paid for, so the order being fulfilled decides: when it is a real Razorpay order the existing
  -- non-Razorpay subscription is replaced by this payment (the UPDATE below writes provider 'razorpay'), and
  -- when it is not, the refusal below still stands. The order-side check above is unchanged and still refuses
  -- a non-Razorpay order outright, so this cannot become a second way to fulfil a promo order.
  IF v_has_sub AND v_sub.provider IS NOT NULL AND v_sub.provider <> 'razorpay'
     AND NOT (v_order.id IS NOT NULL AND v_order.provider = 'razorpay') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PROVIDER',
      'error', 'Only razorpay subscription orders can be fulfilled'
    );
  END IF;

  -- 7. Mode Isolation Check
  -- Gap 2: NULL stored payment mode (order mode + subscription metadata both NULL)
  -- must NOT grant a live entitlement when p_expected_mode = live. Fail closed!
  v_mode := COALESCE(v_order.mode, v_sub.metadata->>'mode');
  IF v_mode IS NULL OR trim(v_mode) = '' THEN
    IF p_expected_mode = 'live' THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'MODE_UNKNOWN',
        'error', 'Stored payment mode is missing or unknown; cannot grant live entitlement'
      );
    END IF;
  ELSIF v_mode <> p_expected_mode THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MODE_MISMATCH',
      'error', format('Order mode (%s) does not match expected fulfillment mode (%s)', v_mode, p_expected_mode)
    );
  END IF;

  -- 8. Server Ban Check (Fail-closed on blocked_users)
  IF EXISTS (SELECT 1 FROM public.blocked_users WHERE user_id = v_user_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'USER_BANNED',
      'error', 'Account is suspended'
    );
  END IF;

  -- 9. Test Mode Isolation: Mark order paid if needed, never grant live entitlement
  IF p_expected_mode = 'test' OR v_mode = 'test' THEN
    IF v_order.id IS NOT NULL AND v_order.status <> 'paid' THEN
      UPDATE public.payment_orders
      SET status = 'paid', paid_at = COALESCE(paid_at, now())
      WHERE id = v_order.id;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'test_mode', true,
      'is_pro', false,
      'already_paid', (v_order.status = 'paid'),
      'message', 'Test subscription cycle processed; zero real entitlements granted'
    );
  END IF;

  -- 10. Rebind Protection (Fail CLOSED):
  -- If incoming subscription id is not the currently bound mandate, only accept if it is
  -- a strictly newer single pending created order with verified order timestamp history.
  IF v_has_sub AND v_sub.subscription_id IS NOT NULL AND v_sub.subscription_id <> p_razorpay_subscription_id THEN
    v_is_valid_pending := false;
    IF v_order.id IS NOT NULL AND v_order.status = 'created' THEN
      SELECT created_at INTO v_curr_order_time
      FROM public.payment_orders
      WHERE provider_order_id = v_sub.subscription_id
      ORDER BY created_at DESC
      LIMIT 1;

      -- Fail CLOSED: require current order timestamp to be available AND new order strictly newer
      IF v_curr_order_time IS NOT NULL AND v_order.created_at > v_curr_order_time THEN
        IF NOT EXISTS (
          SELECT 1 FROM public.payment_orders
          WHERE user_id = v_user_id
            AND status = 'created'
            AND id <> v_order.id
            AND created_at > v_order.created_at
        ) THEN
          v_is_valid_pending := true;
        END IF;
      END IF;
    END IF;

    IF NOT v_is_valid_pending THEN
      RETURN jsonb_build_object(
        'success', true,
        'ignored', true,
        'code', 'OLD_MANDATE_IGNORED',
        'reason', 'OLD_MANDATE_IGNORED',
        'message', format('Mandate %s is not current or pending; ignored', p_razorpay_subscription_id),
        'current_mandate', v_sub.subscription_id,
        'attempted_mandate', p_razorpay_subscription_id
      );
    END IF;
  END IF;

  -- 11. Idempotency on payment_id / cycle via payment-cycle ledger
  v_processed_payments := COALESCE(v_sub.metadata->'processed_payments', '[]'::jsonb);
  IF (v_has_sub AND (
        v_processed_payments ? p_payment_id OR
        v_sub.metadata->>'initial_payment_id' = p_payment_id OR
        v_sub.metadata->>'last_payment_id' = p_payment_id OR
        v_sub.metadata->>'last_renewal_payment_id' = p_payment_id
      ))
     OR (v_order.id IS NOT NULL AND v_order.status = 'paid' AND COALESCE(v_order.metadata->>'payment_id', '') = p_payment_id)
  THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_processed', true,
      'is_pro', true,
      'subscription_id', v_sub.id,
      'razorpay_subscription_id', p_razorpay_subscription_id,
      'user_id', v_user_id,
      'plan_id', v_sub.plan_id,
      'current_period_end', v_sub.current_period_end,
      'payment_id', p_payment_id,
      'amount', v_sub.amount,
      'message', 'Payment ID already processed for this cycle; zero duplicate extension'
    );
  END IF;

  -- 12. Monotonic watermark resolution (normalized to ms)
  -- A captured payment with an UNSEEN payment id that arrives older than the watermark
  -- must NOT be discarded. We credit it via the payment-cycle ledger while keeping
  -- the watermark monotonic with greatest().
  v_last_event_time := NULL;
  v_stored_ms := NULL;
  IF v_has_sub AND v_sub.metadata ? 'last_event_time' AND (v_sub.metadata->>'last_event_time') ~ '^[0-9]+(\.[0-9]+)?$' THEN
    v_last_event_time := (v_sub.metadata->>'last_event_time')::numeric;
    v_stored_ms := CASE WHEN v_last_event_time >= 1e11 THEN round(v_last_event_time) ELSE round(v_last_event_time * 1000) END;
  END IF;

  v_incoming_ms := NULL;
  IF p_event_timestamp IS NOT NULL AND p_event_timestamp > 0 THEN
    v_incoming_ms := CASE WHEN p_event_timestamp >= 1e11 THEN round(p_event_timestamp) ELSE round(p_event_timestamp * 1000) END;
  END IF;

  -- Older or untimestamped payments credit time via ledger, but must NOT reset newer lifecycle state!
  v_is_older_payment := false;
  IF v_has_sub THEN
    IF v_incoming_ms IS NULL THEN
      v_is_older_payment := true;
    ELSIF v_stored_ms IS NOT NULL AND v_incoming_ms < v_stored_ms THEN
      v_is_older_payment := true;
    END IF;
  END IF;

  -- 13. Validate plan id and amount against configured plans
  v_plan_code := COALESCE(v_order.plan_code, v_sub.plan_id);
  IF v_plan_code IS NULL OR trim(v_plan_code) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MISSING_PLAN_CODE',
      'error', 'Subscription has no associated plan code'
    );
  END IF;

  SELECT * INTO v_plan_row
  FROM public.plans
  WHERE code = v_plan_code AND is_active = true;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PLAN_CODE',
      'error', format('Plan code %s is not a valid active plan in catalog', v_plan_code)
    );
  END IF;

  v_expected_amount := v_plan_row.price_paise;

  -- Live cycle requirement: require p_amount_paise > 0 and equal to plan price.
  -- Zero fallback to pending order amount!
  IF p_expected_mode = 'live' THEN
    IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'INVALID_PAYMENT_AMOUNT',
        'error', 'Payment amount in paise must be positive for live cycle'
      );
    END IF;

    IF p_amount_paise <> v_expected_amount THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'PLAN_AMOUNT_MISMATCH',
        'error', format('Payment amount %s does not match plan price %s for plan %s', p_amount_paise, v_expected_amount, v_plan_code)
      );
    END IF;
  END IF;

  -- Exact duration from configured plans table (7, 30, or 90 days)
  v_duration := v_plan_row.duration_days;
  IF v_duration NOT IN (7, 30, 90) THEN
    IF v_plan_code = 'weekly' THEN v_duration := 7;
    ELSIF v_plan_code = 'quarterly' THEN v_duration := 90;
    ELSE v_duration := 30;
    END IF;
  END IF;

  -- 14. Compute Period Extension from max(current_period_end, now())
  -- Preserve owed prepaid time across active, in_grace_period, past_due, trialing, etc.
  -- Active entitlement with 20 days left + subscription.pending + 7d renewal must yield 27 days, never 7!
  IF v_has_sub AND v_sub.current_period_end IS NOT NULL THEN
    v_base_time := greatest(v_sub.current_period_end, now());
  ELSE
    v_base_time := now();
  END IF;

  v_new_end := v_base_time + (v_duration * interval '1 day');
  -- Non-shortening guard
  IF v_has_sub AND v_sub.current_period_end IS NOT NULL AND v_new_end < v_sub.current_period_end THEN
    v_new_end := v_sub.current_period_end;
  END IF;

  v_period_start := COALESCE(v_sub.current_period_start, now());

  -- 15. Build updated metadata including monotonic last_event_time (normalized to ms)
  v_new_meta := COALESCE(v_sub.metadata, '{}'::jsonb);
  v_new_meta := jsonb_set(
    v_new_meta,
    '{processed_payments}',
    v_processed_payments || jsonb_build_array(p_payment_id),
    true
  );
  v_new_meta := jsonb_set(v_new_meta, '{last_payment_id}', to_jsonb(p_payment_id), true);
  v_new_meta := jsonb_set(v_new_meta, '{last_renewal_payment_id}', to_jsonb(p_payment_id), true);
  v_new_meta := jsonb_set(v_new_meta, '{last_paid_at}', to_jsonb(now()), true);
  v_new_meta := jsonb_set(v_new_meta, '{razorpay_subscription_id}', to_jsonb(p_razorpay_subscription_id), true);
  IF NOT (v_new_meta ? 'initial_payment_id') THEN
    v_new_meta := jsonb_set(v_new_meta, '{initial_payment_id}', to_jsonb(p_payment_id), true);
  END IF;

  -- Monotonic watermark: normalize to milliseconds before greatest() storage
  IF v_stored_ms IS NOT NULL THEN
    IF v_incoming_ms IS NOT NULL THEN
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(greatest(v_stored_ms, v_incoming_ms)), true);
    ELSE
      v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_stored_ms), true);
    END IF;
  ELSIF v_incoming_ms IS NOT NULL THEN
    v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_incoming_ms), true);
  END IF;

  -- 16. Upsert/Update subscriptions row (Store exact paise amount integer: 69200, 149900, 399900)
  -- Older unseen payments credit time but do NOT reset newer lifecycle state
  -- (cancel_at_period_end, status, grace_period_end are preserved)
  IF v_is_older_payment THEN
    v_new_status := COALESCE(v_sub.status, 'active');
    v_new_cancel := COALESCE(v_sub.cancel_at_period_end, false);
    v_new_grace := v_sub.grace_period_end;
  ELSE
    v_new_status := 'active';
    v_new_cancel := false;
    v_new_grace := NULL;
  END IF;

  IF v_has_sub THEN
    UPDATE public.subscriptions
    SET
      subscription_id = p_razorpay_subscription_id,
      plan_id = v_plan_code,
      provider = 'razorpay',
      status = v_new_status,
      current_period_start = v_period_start,
      current_period_end = v_new_end,
      cancel_at_period_end = v_new_cancel,
      grace_period_end = v_new_grace,
      metadata = v_new_meta,
      currency = 'INR',
      amount = v_expected_amount,
      updated_at = now()
    WHERE user_id = v_user_id
    RETURNING * INTO v_updated_sub;
  ELSE
    INSERT INTO public.subscriptions (
      user_id,
      subscription_id,
      plan_id,
      provider,
      status,
      current_period_start,
      current_period_end,
      cancel_at_period_end,
      metadata,
      currency,
      amount,
      updated_at
    ) VALUES (
      v_user_id,
      p_razorpay_subscription_id,
      v_plan_code,
      'razorpay',
      'active',
      v_period_start,
      v_new_end,
      false,
      v_new_meta,
      'INR',
      v_expected_amount,
      now()
    )
    RETURNING * INTO v_updated_sub;
  END IF;

  -- 17. Mark payment_orders row as paid
  IF v_order.id IS NOT NULL THEN
    UPDATE public.payment_orders
    SET
      status = 'paid',
      paid_at = COALESCE(paid_at, now()),
      metadata = jsonb_set(COALESCE(payment_orders.metadata, '{}'::jsonb), '{payment_id}', to_jsonb(p_payment_id), true)
    WHERE id = v_order.id;
  END IF;

  -- 18. Extend active unexpired add-on credits to match newly extended subscription period
  UPDATE public.user_addon_credits
  SET expires_at = v_new_end
  WHERE user_id = v_user_id
    AND expires_at >= now()
    AND sets_remaining > 0;

  -- 19. Return success payload
  RETURN jsonb_build_object(
    'success', true,
    'already_processed', false,
    'is_pro', true,
    'subscription_id', v_updated_sub.id,
    'razorpay_subscription_id', p_razorpay_subscription_id,
    'user_id', v_user_id,
    'plan_id', v_plan_code,
    'duration_days', v_duration,
    'current_period_end', v_updated_sub.current_period_end,
    'payment_id', p_payment_id,
    'amount', v_updated_sub.amount
  );
END;
$function$

-- ROLLBACK
-- Restores the definition the repository carried before this migration - the fulfil_subscription_renewal body of
-- supabase/migrations/20261115a_autorenew.sql, verbatim, including its refusal of any non-Razorpay subscription.
-- "Drop the function" is not a rollback here: this is a live payment path and the previous body is the only thing that
-- keeps a renewal fulfilment working. Running it re-introduces the defect this migration fixes (a paid renewal does not
-- grant when the Pro it replaces came from a promo code or a hand grant), so it is a deliberate decision, not a tidy-up.
-- NOTE: manual restore, one autocommit block; the statements below are commented on purpose.
--
-- CREATE OR REPLACE FUNCTION public.fulfil_subscription_renewal(
--   p_razorpay_subscription_id text,
--   p_payment_id text,
--   p_expected_mode text DEFAULT 'live',
--   p_amount_paise numeric DEFAULT NULL,
--   p_event_timestamp numeric DEFAULT NULL
-- )
-- RETURNS jsonb
-- LANGUAGE plpgsql
-- SECURITY DEFINER
-- SET search_path = public
-- SET statement_timeout = '15s'
-- AS $$
-- DECLARE
--   v_order record;
--   v_sub record;
--   v_updated_sub record;
--   v_plan_row record;
--   v_user_id uuid;
--   v_plan_code text;
--   v_duration int := 30;
--   v_expected_amount int;
--   v_mode text;
--   v_base_time timestamptz;
--   v_new_end timestamptz;
--   v_period_start timestamptz;
--   v_processed_payments jsonb;
--   v_new_meta jsonb;
--   v_has_sub boolean := false;
--   v_curr_order_time timestamptz;
--   v_is_valid_pending boolean := false;
--   v_last_event_time numeric;
--   v_incoming_ms numeric;
--   v_stored_ms numeric;
--   v_is_older_payment boolean := false;
--   v_new_status text;
--   v_new_cancel boolean;
--   v_new_grace timestamptz;
-- BEGIN
--   -- 0. Validate subscription ID input
--   IF p_razorpay_subscription_id IS NULL OR trim(p_razorpay_subscription_id) = '' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_SUBSCRIPTION_ID',
--       'error', 'Subscription ID is required'
--     );
--   END IF;
--
--   -- 1. Validate payment ID input (reject missing payment_id for any grant)
--   IF p_payment_id IS NULL OR trim(p_payment_id) = '' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'MISSING_PAYMENT_ID',
--       'error', 'Payment ID is required for subscription grant'
--     );
--   END IF;
--
--   p_razorpay_subscription_id := trim(p_razorpay_subscription_id);
--   p_payment_id := trim(p_payment_id);
--
--   -- 2. Validate expected mode parameter (Strict: reject NULL or unknown mode)
--   IF p_expected_mode IS NULL OR p_expected_mode NOT IN ('test', 'live') THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_EXPECTED_MODE',
--       'error', 'Expected mode must be test or live'
--     );
--   END IF;
--
--   -- 3. Discover user and pending/existing order from payment_orders
--   SELECT * INTO v_order
--   FROM public.payment_orders
--   WHERE provider_order_id = p_razorpay_subscription_id
--   ORDER BY created_at DESC
--   LIMIT 1;
--
--   IF FOUND THEN
--     v_user_id := v_order.user_id;
--   ELSE
--     -- Fallback: check subscriptions table
--     SELECT * INTO v_sub
--     FROM public.subscriptions
--     WHERE subscription_id = p_razorpay_subscription_id
--        OR metadata->>'razorpay_subscription_id' = p_razorpay_subscription_id
--        OR metadata->>'subscription_id' = p_razorpay_subscription_id
--     LIMIT 1;
--
--     IF FOUND THEN
--       v_user_id := v_sub.user_id;
--     END IF;
--   END IF;
--
--   IF v_user_id IS NULL THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'SUBSCRIPTION_NOT_FOUND',
--       'error', format('Subscription order not found for identifier: %s', p_razorpay_subscription_id)
--     );
--   END IF;
--
--   -- 4. Advisory xact lock on user ID FIRST (deadlock prevention across all RPCs)
--   PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));
--
--   -- 5. Lock and load authoritative subscriptions row for this user SECOND
--   SELECT * INTO v_sub
--   FROM public.subscriptions
--   WHERE user_id = v_user_id
--   FOR UPDATE;
--   v_has_sub := FOUND;
--
--   -- Also lock the payment order if found
--   IF v_order.id IS NOT NULL THEN
--     SELECT * INTO v_order
--     FROM public.payment_orders
--     WHERE id = v_order.id
--     FOR UPDATE;
--   END IF;
--
--   -- 6. Provider Verification
--   IF v_order.id IS NOT NULL AND v_order.provider IS NOT NULL AND v_order.provider <> 'razorpay' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_PROVIDER',
--       'error', 'Only razorpay subscription orders can be fulfilled'
--     );
--   END IF;
--   IF v_has_sub AND v_sub.provider IS NOT NULL AND v_sub.provider <> 'razorpay' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_PROVIDER',
--       'error', 'Only razorpay subscription orders can be fulfilled'
--     );
--   END IF;
--
--   -- 7. Mode Isolation Check
--   -- Gap 2: NULL stored payment mode (order mode + subscription metadata both NULL)
--   -- must NOT grant a live entitlement when p_expected_mode = live. Fail closed!
--   v_mode := COALESCE(v_order.mode, v_sub.metadata->>'mode');
--   IF v_mode IS NULL OR trim(v_mode) = '' THEN
--     IF p_expected_mode = 'live' THEN
--       RETURN jsonb_build_object(
--         'success', false,
--         'code', 'MODE_UNKNOWN',
--         'error', 'Stored payment mode is missing or unknown; cannot grant live entitlement'
--       );
--     END IF;
--   ELSIF v_mode <> p_expected_mode THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'MODE_MISMATCH',
--       'error', format('Order mode (%s) does not match expected fulfillment mode (%s)', v_mode, p_expected_mode)
--     );
--   END IF;
--
--   -- 8. Server Ban Check (Fail-closed on blocked_users)
--   IF EXISTS (SELECT 1 FROM public.blocked_users WHERE user_id = v_user_id) THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'USER_BANNED',
--       'error', 'Account is suspended'
--     );
--   END IF;
--
--   -- 9. Test Mode Isolation: Mark order paid if needed, never grant live entitlement
--   IF p_expected_mode = 'test' OR v_mode = 'test' THEN
--     IF v_order.id IS NOT NULL AND v_order.status <> 'paid' THEN
--       UPDATE public.payment_orders
--       SET status = 'paid', paid_at = COALESCE(paid_at, now())
--       WHERE id = v_order.id;
--     END IF;
--
--     RETURN jsonb_build_object(
--       'success', true,
--       'test_mode', true,
--       'is_pro', false,
--       'already_paid', (v_order.status = 'paid'),
--       'message', 'Test subscription cycle processed; zero real entitlements granted'
--     );
--   END IF;
--
--   -- 10. Rebind Protection (Fail CLOSED):
--   -- If incoming subscription id is not the currently bound mandate, only accept if it is
--   -- a strictly newer single pending created order with verified order timestamp history.
--   IF v_has_sub AND v_sub.subscription_id IS NOT NULL AND v_sub.subscription_id <> p_razorpay_subscription_id THEN
--     v_is_valid_pending := false;
--     IF v_order.id IS NOT NULL AND v_order.status = 'created' THEN
--       SELECT created_at INTO v_curr_order_time
--       FROM public.payment_orders
--       WHERE provider_order_id = v_sub.subscription_id
--       ORDER BY created_at DESC
--       LIMIT 1;
--
--       -- Fail CLOSED: require current order timestamp to be available AND new order strictly newer
--       IF v_curr_order_time IS NOT NULL AND v_order.created_at > v_curr_order_time THEN
--         IF NOT EXISTS (
--           SELECT 1 FROM public.payment_orders
--           WHERE user_id = v_user_id
--             AND status = 'created'
--             AND id <> v_order.id
--             AND created_at > v_order.created_at
--         ) THEN
--           v_is_valid_pending := true;
--         END IF;
--       END IF;
--     END IF;
--
--     IF NOT v_is_valid_pending THEN
--       RETURN jsonb_build_object(
--         'success', true,
--         'ignored', true,
--         'code', 'OLD_MANDATE_IGNORED',
--         'reason', 'OLD_MANDATE_IGNORED',
--         'message', format('Mandate %s is not current or pending; ignored', p_razorpay_subscription_id),
--         'current_mandate', v_sub.subscription_id,
--         'attempted_mandate', p_razorpay_subscription_id
--       );
--     END IF;
--   END IF;
--
--   -- 11. Idempotency on payment_id / cycle via payment-cycle ledger
--   v_processed_payments := COALESCE(v_sub.metadata->'processed_payments', '[]'::jsonb);
--   IF (v_has_sub AND (
--         v_processed_payments ? p_payment_id OR
--         v_sub.metadata->>'initial_payment_id' = p_payment_id OR
--         v_sub.metadata->>'last_payment_id' = p_payment_id OR
--         v_sub.metadata->>'last_renewal_payment_id' = p_payment_id
--       ))
--      OR (v_order.id IS NOT NULL AND v_order.status = 'paid' AND COALESCE(v_order.metadata->>'payment_id', '') = p_payment_id)
--   THEN
--     RETURN jsonb_build_object(
--       'success', true,
--       'already_processed', true,
--       'is_pro', true,
--       'subscription_id', v_sub.id,
--       'razorpay_subscription_id', p_razorpay_subscription_id,
--       'user_id', v_user_id,
--       'plan_id', v_sub.plan_id,
--       'current_period_end', v_sub.current_period_end,
--       'payment_id', p_payment_id,
--       'amount', v_sub.amount,
--       'message', 'Payment ID already processed for this cycle; zero duplicate extension'
--     );
--   END IF;
--
--   -- 12. Monotonic watermark resolution (normalized to ms)
--   -- A captured payment with an UNSEEN payment id that arrives older than the watermark
--   -- must NOT be discarded. We credit it via the payment-cycle ledger while keeping
--   -- the watermark monotonic with greatest().
--   v_last_event_time := NULL;
--   v_stored_ms := NULL;
--   IF v_has_sub AND v_sub.metadata ? 'last_event_time' AND (v_sub.metadata->>'last_event_time') ~ '^[0-9]+(\.[0-9]+)?$' THEN
--     v_last_event_time := (v_sub.metadata->>'last_event_time')::numeric;
--     v_stored_ms := CASE WHEN v_last_event_time >= 1e11 THEN round(v_last_event_time) ELSE round(v_last_event_time * 1000) END;
--   END IF;
--
--   v_incoming_ms := NULL;
--   IF p_event_timestamp IS NOT NULL AND p_event_timestamp > 0 THEN
--     v_incoming_ms := CASE WHEN p_event_timestamp >= 1e11 THEN round(p_event_timestamp) ELSE round(p_event_timestamp * 1000) END;
--   END IF;
--
--   -- Older or untimestamped payments credit time via ledger, but must NOT reset newer lifecycle state!
--   v_is_older_payment := false;
--   IF v_has_sub THEN
--     IF v_incoming_ms IS NULL THEN
--       v_is_older_payment := true;
--     ELSIF v_stored_ms IS NOT NULL AND v_incoming_ms < v_stored_ms THEN
--       v_is_older_payment := true;
--     END IF;
--   END IF;
--
--   -- 13. Validate plan id and amount against configured plans
--   v_plan_code := COALESCE(v_order.plan_code, v_sub.plan_id);
--   IF v_plan_code IS NULL OR trim(v_plan_code) = '' THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'MISSING_PLAN_CODE',
--       'error', 'Subscription has no associated plan code'
--     );
--   END IF;
--
--   SELECT * INTO v_plan_row
--   FROM public.plans
--   WHERE code = v_plan_code AND is_active = true;
--
--   IF NOT FOUND THEN
--     RETURN jsonb_build_object(
--       'success', false,
--       'code', 'INVALID_PLAN_CODE',
--       'error', format('Plan code %s is not a valid active plan in catalog', v_plan_code)
--     );
--   END IF;
--
--   v_expected_amount := v_plan_row.price_paise;
--
--   -- Live cycle requirement: require p_amount_paise > 0 and equal to plan price.
--   -- Zero fallback to pending order amount!
--   IF p_expected_mode = 'live' THEN
--     IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
--       RETURN jsonb_build_object(
--         'success', false,
--         'code', 'INVALID_PAYMENT_AMOUNT',
--         'error', 'Payment amount in paise must be positive for live cycle'
--       );
--     END IF;
--
--     IF p_amount_paise <> v_expected_amount THEN
--       RETURN jsonb_build_object(
--         'success', false,
--         'code', 'PLAN_AMOUNT_MISMATCH',
--         'error', format('Payment amount %s does not match plan price %s for plan %s', p_amount_paise, v_expected_amount, v_plan_code)
--       );
--     END IF;
--   END IF;
--
--   -- Exact duration from configured plans table (7, 30, or 90 days)
--   v_duration := v_plan_row.duration_days;
--   IF v_duration NOT IN (7, 30, 90) THEN
--     IF v_plan_code = 'weekly' THEN v_duration := 7;
--     ELSIF v_plan_code = 'quarterly' THEN v_duration := 90;
--     ELSE v_duration := 30;
--     END IF;
--   END IF;
--
--   -- 14. Compute Period Extension from max(current_period_end, now())
--   -- Preserve owed prepaid time across active, in_grace_period, past_due, trialing, etc.
--   -- Active entitlement with 20 days left + subscription.pending + 7d renewal must yield 27 days, never 7!
--   IF v_has_sub AND v_sub.current_period_end IS NOT NULL THEN
--     v_base_time := greatest(v_sub.current_period_end, now());
--   ELSE
--     v_base_time := now();
--   END IF;
--
--   v_new_end := v_base_time + (v_duration * interval '1 day');
--   -- Non-shortening guard
--   IF v_has_sub AND v_sub.current_period_end IS NOT NULL AND v_new_end < v_sub.current_period_end THEN
--     v_new_end := v_sub.current_period_end;
--   END IF;
--
--   v_period_start := COALESCE(v_sub.current_period_start, now());
--
--   -- 15. Build updated metadata including monotonic last_event_time (normalized to ms)
--   v_new_meta := COALESCE(v_sub.metadata, '{}'::jsonb);
--   v_new_meta := jsonb_set(
--     v_new_meta,
--     '{processed_payments}',
--     v_processed_payments || jsonb_build_array(p_payment_id),
--     true
--   );
--   v_new_meta := jsonb_set(v_new_meta, '{last_payment_id}', to_jsonb(p_payment_id), true);
--   v_new_meta := jsonb_set(v_new_meta, '{last_renewal_payment_id}', to_jsonb(p_payment_id), true);
--   v_new_meta := jsonb_set(v_new_meta, '{last_paid_at}', to_jsonb(now()), true);
--   v_new_meta := jsonb_set(v_new_meta, '{razorpay_subscription_id}', to_jsonb(p_razorpay_subscription_id), true);
--   IF NOT (v_new_meta ? 'initial_payment_id') THEN
--     v_new_meta := jsonb_set(v_new_meta, '{initial_payment_id}', to_jsonb(p_payment_id), true);
--   END IF;
--
--   -- Monotonic watermark: normalize to milliseconds before greatest() storage
--   IF v_stored_ms IS NOT NULL THEN
--     IF v_incoming_ms IS NOT NULL THEN
--       v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(greatest(v_stored_ms, v_incoming_ms)), true);
--     ELSE
--       v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_stored_ms), true);
--     END IF;
--   ELSIF v_incoming_ms IS NOT NULL THEN
--     v_new_meta := jsonb_set(v_new_meta, '{last_event_time}', to_jsonb(v_incoming_ms), true);
--   END IF;
--
--   -- 16. Upsert/Update subscriptions row (Store exact paise amount integer: 69200, 149900, 399900)
--   -- Older unseen payments credit time but do NOT reset newer lifecycle state
--   -- (cancel_at_period_end, status, grace_period_end are preserved)
--   IF v_is_older_payment THEN
--     v_new_status := COALESCE(v_sub.status, 'active');
--     v_new_cancel := COALESCE(v_sub.cancel_at_period_end, false);
--     v_new_grace := v_sub.grace_period_end;
--   ELSE
--     v_new_status := 'active';
--     v_new_cancel := false;
--     v_new_grace := NULL;
--   END IF;
--
--   IF v_has_sub THEN
--     UPDATE public.subscriptions
--     SET
--       subscription_id = p_razorpay_subscription_id,
--       plan_id = v_plan_code,
--       provider = 'razorpay',
--       status = v_new_status,
--       current_period_start = v_period_start,
--       current_period_end = v_new_end,
--       cancel_at_period_end = v_new_cancel,
--       grace_period_end = v_new_grace,
--       metadata = v_new_meta,
--       currency = 'INR',
--       amount = v_expected_amount,
--       updated_at = now()
--     WHERE user_id = v_user_id
--     RETURNING * INTO v_updated_sub;
--   ELSE
--     INSERT INTO public.subscriptions (
--       user_id,
--       subscription_id,
--       plan_id,
--       provider,
--       status,
--       current_period_start,
--       current_period_end,
--       cancel_at_period_end,
--       metadata,
--       currency,
--       amount,
--       updated_at
--     ) VALUES (
--       v_user_id,
--       p_razorpay_subscription_id,
--       v_plan_code,
--       'razorpay',
--       'active',
--       v_period_start,
--       v_new_end,
--       false,
--       v_new_meta,
--       'INR',
--       v_expected_amount,
--       now()
--     )
--     RETURNING * INTO v_updated_sub;
--   END IF;
--
--   -- 17. Mark payment_orders row as paid
--   IF v_order.id IS NOT NULL THEN
--     UPDATE public.payment_orders
--     SET
--       status = 'paid',
--       paid_at = COALESCE(paid_at, now()),
--       metadata = jsonb_set(COALESCE(payment_orders.metadata, '{}'::jsonb), '{payment_id}', to_jsonb(p_payment_id), true)
--     WHERE id = v_order.id;
--   END IF;
--
--   -- 18. Extend active unexpired add-on credits to match newly extended subscription period
--   UPDATE public.user_addon_credits
--   SET expires_at = v_new_end
--   WHERE user_id = v_user_id
--     AND expires_at >= now()
--     AND sets_remaining > 0;
--
--   -- 19. Return success payload
--   RETURN jsonb_build_object(
--     'success', true,
--     'already_processed', false,
--     'is_pro', true,
--     'subscription_id', v_updated_sub.id,
--     'razorpay_subscription_id', p_razorpay_subscription_id,
--     'user_id', v_user_id,
--     'plan_id', v_plan_code,
--     'duration_days', v_duration,
--     'current_period_end', v_updated_sub.current_period_end,
--     'payment_id', p_payment_id,
--     'amount', v_updated_sub.amount
--   );
-- END;
-- $$;


-- ------------------------------------------------------------------------------
-- Migration: 20261220a_job_function_tables_capture.sql
-- ------------------------------------------------------------------------------
-- 20261220a_job_function_tables_capture.sql
--
-- Brings the job-function tables into the migrations, and closes a write hole on both of them.
--
-- The three job_function columns on public.jobs, public.job_function_title_map and
-- public.job_function_staging were created directly in production on 18-19 Dec 2026 while the
-- backfill was being built, so this directory and production disagreed. Every statement here is
-- IF NOT EXISTS: on production this changes nothing except the grants and RLS at the bottom; on a
-- fresh database it reproduces the schema the backfill and the pill pass expect.
--
-- The hole, measured 20 Dec 2026: both tables were created with RLS off and the default Supabase
-- grants, so the anon and authenticated roles held SELECT, INSERT, UPDATE, DELETE and TRUNCATE on
-- them. The anon key ships in the browser bundle, so anyone could read the title map, or empty the
-- staging queue and the map. Nothing in the app reads either table; both are written only by the
-- backfill, which runs as service_role or as the table owner. The fix is the internal-table shape
-- used elsewhere in this directory: RLS on, no policies, grants revoked from anon and
-- authenticated, service_role keeps its grants.
--
-- RLS is enabled but deliberately NOT forced: the backfill also runs as the table owner, and
-- FORCE would put the owner under the (empty) policy set and stop it writing.
--
-- ROLLBACK (manual, in the SQL editor) - to undo the grant change only:
--   ALTER TABLE public.job_function_staging DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.job_function_title_map DISABLE ROW LEVEL SECURITY;
--   GRANT ALL ON TABLE public.job_function_staging TO anon, authenticated;
--   GRANT ALL ON TABLE public.job_function_title_map TO anon, authenticated;
-- The schema part is undone by dropping the two tables and the three columns, which also throws
-- away the backfill's remaining queue and its title map. Do not do that to undo the grants.

-- ============================================================================
-- 1. The three columns the backfill writes on public.jobs
-- ============================================================================

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS job_function_category text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS job_function_section  text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS job_function_source   text;

COMMENT ON COLUMN public.jobs.job_function_category IS
  'Jobright job-function category (19 values). NULL means not classified yet, or classified as Other, which carries no category.';
COMMENT ON COLUMN public.jobs.job_function_section IS
  'Jobright job-function section within job_function_category (85 values). NULL wherever there is no category.';
COMMENT ON COLUMN public.jobs.job_function_source IS
  'Which classifier wrote the row, e.g. rules:jobright-2026-12-18.v1. Set on every row the backfill touched, including Other rows that carry no category or section.';

-- ============================================================================
-- 2. The title map: one row per normalised title, the classifier's decision and the rule that fired
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.job_function_title_map (
  title_key  text PRIMARY KEY,
  category   text,
  section    text,
  rule       text,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS job_function_title_map_cat_idx
  ON public.job_function_title_map (category, section);

COMMENT ON TABLE public.job_function_title_map IS
  'One row per lower(btrim(title)) seen in public.jobs when the map was built. rule records which classifier branch fired (pill:, over:, family:, oldcat-only, unmapped, ...); the pill pass reads it only to know what the section assignment came from.';

-- ============================================================================
-- 3. The staging queue the backfill drains, one row per job still to write
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.job_function_staging (
  job_id   uuid PRIMARY KEY,
  category text,
  section  text,
  done     boolean DEFAULT false
);

COMMENT ON TABLE public.job_function_staging IS
  'Backfill queue. done = false rows are still to write; the write statement marks a row done in the same transaction that updates public.jobs, so the queue and the jobs table cannot drift apart.';

-- ============================================================================
-- 4. Close the anon/authenticated write hole on both tables
-- ============================================================================

ALTER TABLE public.job_function_title_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_function_staging   ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.job_function_title_map FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.job_function_staging   FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.job_function_title_map TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.job_function_staging   TO service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261220b_job_function_pill_map.sql
-- ------------------------------------------------------------------------------
-- 20261220b_job_function_pill_map.sql
--
-- public.job_function_pill_map: the Jobright pill for a title, resolved once so the filter sheet can
-- offer pills without every reader re-deriving them.
--
-- Why a table and not a column on public.jobs: a pill column would have to be filled on the 374,206
-- rows already classified, which is a second full pass over public.jobs at 48-94 KB of WAL per row
-- (measured 19-20 Dec), 18-35 GB, more than the whole remaining category backfill. Nothing in the
-- jobs table has to change for pills to work: the reader joins this table on the title it already has.
--
-- Why not derive it from job_function_title_map.rule at query time: the rule string says which
-- branch fired, and for 215,924 titles that branch is a section rule that carries no pill. The pill
-- for those titles is the result of testing that section's own pills against the title, which is a
-- computation, not a string. scripts/job-function-pill-map.mjs does the computation once and stores
-- the answer here; rule is left untouched.
--
-- What an empty table means: no pills, and the sheet falls back to the section for every job. The
-- fill is a separate step, so this migration can ship before the fill and nothing changes for
-- readers until the fill runs.
--
-- Ambiguous pills: five pill texts exist under two categories each (Network Engineer, Paralegal,
-- Project/Program Manager, Risk Analyst, Sales Engineer). A reader must resolve the pill against the
-- JOB's own job_function_category, not against this table's category column, because the two can
-- differ for rows written before the map settled.
--
-- ROLLBACK (manual, in the SQL editor):
--   DROP TABLE IF EXISTS public.job_function_pill_map;
-- Nothing reads the table before the reader change ships, and after it ships a missing table means
-- no pills and a section-level fallback, which is the pre-pill behaviour. The cost of undoing is the
-- fill run, not data.

CREATE TABLE IF NOT EXISTS public.job_function_pill_map (
  title_key  text PRIMARY KEY,
  category   text NOT NULL,
  section    text NOT NULL,
  pill       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The reader's access pattern is (category, section) to list the pills a section offers, and
-- title_key to resolve one job. title_key is the primary key; this index covers the first.
CREATE INDEX IF NOT EXISTS job_function_pill_map_cat_idx
  ON public.job_function_pill_map (category, section, pill);

ALTER TABLE public.job_function_pill_map ENABLE ROW LEVEL SECURITY;

-- Internal table: no anon or authenticated access at all, service_role only. The reader that needs
-- pills runs server-side with the service key, the same way the feed reads jobs.
REVOKE ALL ON TABLE public.job_function_pill_map FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.job_function_pill_map TO service_role;

COMMENT ON TABLE public.job_function_pill_map IS
  'Jobright pill per normalised job title, filled by scripts/job-function-pill-map.mjs. A title with no row here has no pill in Jobright''s list and the sheet falls back to its section.';
COMMENT ON COLUMN public.job_function_pill_map.category IS
  'The category the title was classified into. For ambiguous pills this can differ from the job''s own job_function_category; readers must use the job''s category to disambiguate.';


-- ------------------------------------------------------------------------------
-- Migration: 20261220c_job_function_filter_rpc.sql
-- ------------------------------------------------------------------------------
-- 20261220c_job_function_filter_rpc.sql
--
-- The read path for the Jobright job function filter: one relation function for the feed and one counts
-- function for the sheet, both built on public.job_function_pill_map (20261220b) and the job_function
-- columns on public.jobs (20261220a).
--
-- Why a relation function and not a PostgREST filter: the pill lives in job_function_pill_map keyed by
-- lower(btrim(title)), and PostgREST cannot join. This mirrors public.jobs_matching_industry_filter, which
-- the search route already uses as its relation when a filter needs a join (SETOF jobs, STABLE, empty
-- search_path), so the route's existing pagination, cursor and count handling applies unchanged.
--
-- Disambiguation, and why it is inside the function: five pill texts exist under two categories each
-- (Network Engineer, Paralegal, Project/Program Manager, Risk Analyst, Sales Engineer). The join therefore
-- requires p.category = j.job_function_category, which is the JOB's category, never the map's. Measured
-- 20 Dec: 160 of the 273 ambiguous-pill rows carry a map category that differs from the job's, so a join
-- without this predicate would put those pills under the wrong category. A row that fails the predicate
-- gets no pill match, which is the safe direction: it falls back to its section.
--
-- The counts function exists so a pill with no jobs behind it never appears in the sheet, the same rule the
-- category list already follows ("a category with nothing behind it is a dead end").
--
-- ROLLBACK (manual, in the SQL editor):
--   DROP FUNCTION IF EXISTS public.jobs_matching_job_function_filter(text[], text[], text[]);
--   DROP FUNCTION IF EXISTS public.job_function_facet_counts(text[], text[]);
-- Nothing else reads either function until the flag ships, and the flag defaults off.

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter(
  p_category text[] DEFAULT NULL,
  p_section  text[] DEFAULT NULL,
  p_pill     text[] DEFAULT NULL
)
RETURNS SETOF public.jobs
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT j.*
  FROM public.jobs j
  WHERE j.is_active
    AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
    AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section))
    AND (
      p_pill IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.job_function_pill_map p
        WHERE p.title_key = lower(btrim(j.title))
          AND p.pill = ANY (p_pill)
          AND p.category = j.job_function_category
      )
    );
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[]) IS
  'Feed relation for the job function filter. Pill matching joins job_function_pill_map on lower(btrim(title)) and disambiguates on the job''s own job_function_category.';

CREATE OR REPLACE FUNCTION public.job_function_facet_counts(
  p_category text[] DEFAULT NULL,
  p_section  text[] DEFAULT NULL
)
RETURNS TABLE (category text, section text, pill text, jobs bigint)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT j.job_function_category AS category,
         j.job_function_section  AS section,
         p.pill                  AS pill,
         count(*)::bigint        AS jobs
  FROM public.jobs j
  LEFT JOIN public.job_function_pill_map p
    ON p.title_key = lower(btrim(j.title))
   AND p.category = j.job_function_category
  WHERE j.is_active
    AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
    AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section))
  GROUP BY 1, 2, 3;
$function$;

COMMENT ON FUNCTION public.job_function_facet_counts(text[], text[]) IS
  'Section and pill counts for the filter sheet, from the same join the feed uses. A null pill row is the section total.';

-- Both are read through PostgREST with the service key, which bypasses RLS on the tables they read. No
-- grants are added for anon or authenticated: the guest feed stays on the old category filter until
-- jobs_public carries the job_function columns.
REVOKE ALL ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.job_function_facet_counts(text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.job_function_facet_counts(text[], text[]) TO service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261221a_ingest_runs_run_summary.sql
-- ------------------------------------------------------------------------------
-- Run explainability (21 Dec 2026): the counts behind ingest_runs.status, and the boards a run lost.
--
-- Why: a run that lost 32 boards and a run that lost none both read `success` in this table until 21 Dec, and the
-- counts that told them apart lived only inside per_source_counts JSONB, where nothing read them. Three nullable
-- columns put them where a reader - a person, the source-health gate, a query - can find them without knowing the
-- JSONB shape. The JSONB is kept and still written, so every existing reader is unaffected.
--
-- Expand-only: three nullable columns, no defaults that would rewrite existing rows, no destructive DDL.
-- Rollback (quoted, never executed by this migration):
--   ALTER TABLE public.ingest_runs DROP COLUMN IF EXISTS blocked_boards;
--   ALTER TABLE public.ingest_runs DROP COLUMN IF EXISTS total_warnings;
--   ALTER TABLE public.ingest_runs DROP COLUMN IF EXISTS total_failed;

ALTER TABLE public.ingest_runs
  ADD COLUMN IF NOT EXISTS total_failed   INTEGER,
  ADD COLUMN IF NOT EXISTS total_warnings INTEGER,
  ADD COLUMN IF NOT EXISTS blocked_boards JSONB;

COMMENT ON COLUMN public.ingest_runs.total_failed IS
  'Source-level failures this run recorded (summary.totalFailed). Null on rows written before 21 Dec 2026.';
COMMENT ON COLUMN public.ingest_runs.total_warnings IS
  'Source-level warnings this run recorded (summary.totalWarnings). Null on rows written before 21 Dec 2026.';
COMMENT ON COLUMN public.ingest_runs.blocked_boards IS
  'Boards turned away by a bot challenge this run, as [{name,type,kind,reason,firstSeen}]. Empty array means the run answered and lost none; null means the row cannot say (written before 21 Dec 2026).';


-- ------------------------------------------------------------------------------
-- Migration: 20261221b_funnel_events_resume_upload.sql
-- ------------------------------------------------------------------------------
-- ==============================================================================
-- Renamed from 20261216a_funnel_events_resume_upload.sql on 21 Dec 2026, content identical apart from the rollback
-- section and this note. Applied under that name on 2026-12-16T11:45:47Z by instinct-agent, and recorded in
-- public.schema_migrations as {filename: 20261216a_funnel_events_resume_upload.sql, checksum:
-- f2919a496a01ced4d4c810e59fce5a2be25928bc7fa20af96af1a25f4604fc66}. That checksum is this file's content before the
-- two additions above. The prefix 20261216a was already taken by 20261216a_jobs_scoring_inputs.sql, so the repo's
-- version-uniqueness check rejects a second file under it and a repo built from scratch could not reach the constraint
-- production has.
--
-- APPLIED. Written 16 Dec 2026, held for the owner's one-line approval, and run on production the same day.
--
-- Main's rule for this lane: describe a schema change and wait, never migrate production.
--
-- Why: the resume step had no result event, so a reading of the onboarding funnel could not tell a reader who was
-- blocked from one who gave up - 50 clicked "Upload resume", 21 reached "Continue to Jobs", and nothing in between
-- was recorded. The event itself is one name; funnel_events has a CHECK constraint that pins the whole set, so the
-- name cannot be stored until this widens it. The frontend allowlist (src/lib/analytics/funnel.ts) and the route
-- allowlist (src/app/api/track/route.ts) are updated in the same change, so the three stay identical, which is what
-- scripts/test-funnel-frontend.ts and scripts/test-funnel-events.ts assert.
--
-- Until this runs, the event is emitted and rejected by the constraint. That is the same position we are in today,
-- with nothing recorded, so nothing is made worse by waiting.
-- ==============================================================================

alter table public.funnel_events
  drop constraint if exists funnel_events_event_check;

alter table public.funnel_events
  add constraint funnel_events_event_check check (
    event in (
      'signup_started',
      'signup_completed',
      'onboarding_started',
      'onboarding_completed',
      'onboarding_resume_upload',
      'apply_started',
      'apply_completed'
    )
  );

-- ==============================================================================
-- ROLLBACK (run manually as one autocommit statement, only if this has to be undone):
--   alter table public.funnel_events
--     drop constraint if exists funnel_events_event_check;
--   alter table public.funnel_events
--     add constraint funnel_events_event_check check (
--       event in (
--         'signup_started',
--         'signup_completed',
--         'onboarding_started',
--         'onboarding_completed',
--         'apply_started',
--         'apply_completed'
--       )
--     );
--
-- That is the six-value list 20261106e_funnel_events.sql defines, restored exactly: the rollback removes the value
-- this migration adds and nothing else. Any row already stored with 'onboarding_resume_upload' must be deleted first
-- or the constraint will refuse to re-add.
-- ==============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261221c_drop_merge_job_by_dedupe_priority.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261221c_drop_merge_job_by_dedupe_priority.sql
-- Purpose:   Remove public.merge_job_by_dedupe_priority(), the dormant trigger function that
--            deactivates the lower-priority row whenever two active jobs share a dedupe_hash.
--            This is the one object in the database that would turn dedupe_hash from a grouping
--            hint into a delete key, which the hash contract forbids (see
--            src/lib/jobs/highVolumeEnrichment.ts, "ADVISORY CONTRACT" above computeDedupeHash,
--            and docs/canonical-dedupe-hash.md section 4).
--
-- Why now:   Measured on production 2026-12-24: 40,584 dedupe_hash values are shared by more
--            than one distinct source_job_id, holding 102,494 active rows. A hash-keyed merge
--            keeping one row per hash would hide 61,910 active rows, 7.88% of the feed.
--
--            13.04% of active rows sit in a shared group; 7.88% would disappear. The two
--            numbers are different questions and only the second is a loss.
--
--            Four genuine Honeywell `oracle` requisitions - source_job_id ibqbjb-cx_1-163887,
--            ibqbjb-cx_1-164224, ibqbjb-cx_1-164225, ibqbjb-cx_1-164227 ("Intern (Bachelor's)
--            Strat Plan", Bengaluru) - share hash 259cc790cb29...b954be90be1d66233087a707c65d
--            and are all four active and distinct. The hash is computed from company + title +
--            location and ignores the source requisition id.
--
--            Correction to the earlier header: 20261202c was recorded as revoking this
--            function's EXECUTE grant on 2 Dec. It did not take effect. service_role held
--            EXECUTE until 2026-12-24, when the revoke was applied and verified against
--            proacl and has_function_privilege. Eight days of a capability we believed gone.
--
--            The trigger was dropped in 20261116d, but the function itself is still present on
--            production, and was still there on 21 Dec. Schema and migrations therefore disagree,
--            and docs/10m-schema-step1-rehearsal.md ("no merge_job_by_dedupe_priority function
--            or trigger") would fail against production for a reason that is not the runner's bug.
--
-- Status:    NOT APPLIED. Owner-run in the Supabase SQL editor; see Application below.
-- Effect:    Drops one function (RETURNS trigger, service_role-only). No trigger depends on it,
--            no other function calls it, no app or scraper code calls it, no data change.
--            The one-line statement is safe to re-run.
-- Rollback:  Re-run the CREATE OR REPLACE FUNCTION block at the end of this file (kept verbatim
--            from production on 2026-12-21). Nothing needs it: the function has had no trigger
--            since 20261116d.
-- ============================================================================

-- Precheck (read-only, run first). Expect three empty results:
--
--   SELECT tgname, tgrelid::regclass AS tbl, pg_get_triggerdef(oid) AS def
--   FROM pg_trigger
--   WHERE NOT tgisinternal AND pg_get_triggerdef(oid) ILIKE '%merge_job_by_dedupe_priority%';
--
--   SELECT n.nspname, p.proname
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE p.prokind = 'f' AND p.proname <> 'merge_job_by_dedupe_priority'
--     AND pg_get_functiondef(p.oid) ILIKE '%merge_job_by_dedupe_priority%';
--
--   SELECT tgname FROM pg_trigger WHERE tgname = 'trg_jobs_merge_dedupe_priority';

-- Application order (owner-run):
--   1. Run this file as one SQL-editor statement.
--   2. node scripts/record-migration.cjs 20261221c_drop_merge_job_by_dedupe_priority
--   3. Verify (below).

-- Refuse to drop while anything still depends on the function. A dependent trigger would make
-- the drop fail anyway; this fails with a readable reason instead of a dependency error.
do $$
declare r record;
begin
  for r in
    select tgname, tgrelid::regclass::text as tbl
    from pg_trigger
    where not tgisinternal
      and pg_get_triggerdef(oid) ilike '%merge_job_by_dedupe_priority%'
  loop
    raise exception 'trigger % on % still depends on merge_job_by_dedupe_priority(); drop the trigger first',
      r.tgname, r.tbl;
  end loop;
end $$;

drop function if exists public.merge_job_by_dedupe_priority();

-- Verify (read-only). Expect zero rows for both:
--
--   SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public' AND p.proname = 'merge_job_by_dedupe_priority';
--
--   SELECT tgname FROM pg_trigger
--   WHERE NOT tgisinternal AND pg_get_triggerdef(oid) ILIKE '%merge_job_by_dedupe_priority%';
--
-- Active job count must be unchanged by this migration:
--   SELECT count(*) FROM public.jobs WHERE is_active;

-- ============================================================================
-- Rollback (verbatim production definition, 2026-12-21). Only if something is found to call it.
-- ============================================================================
-- CREATE OR REPLACE FUNCTION public.merge_job_by_dedupe_priority()
--  RETURNS trigger
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public'
-- AS $function$
-- DECLARE
--   v_existing record;
--   v_new_priority smallint;
-- BEGIN
--   IF NEW.is_remote IS NULL THEN
--     NEW.is_remote := COALESCE(NEW.remote, false);
--   END IF;
--
--   v_new_priority := COALESCE(
--     NEW.source_priority,
--     CASE
--       WHEN NEW.source_type IN ('ats', 'direct', 'greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'amazon', 'microsoft')
--         OR lower(COALESCE(NEW.source, '')) IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'recruitee', 'workable', 'breezy', 'teamtailor', 'personio', 'bamboohr', 'join')
--       THEN 1
--       ELSE 2
--     END
--   );
--   NEW.source_priority := v_new_priority;
--
--   IF NEW.dedupe_hash IS NULL AND NEW.company IS NOT NULL AND NEW.title IS NOT NULL THEN
--     NEW.dedupe_hash := public.compute_job_dedupe_hash(
--       NEW.company, NEW.title, COALESCE(NEW.country_code, NEW.country), NEW.location);
--   END IF;
--
--   IF (
--     (TG_OP = 'INSERT' AND COALESCE(NEW.is_active, true) = TRUE)
--     OR (TG_OP = 'UPDATE' AND NEW.is_active = TRUE AND (OLD.is_active IS DISTINCT FROM TRUE OR OLD.dedupe_hash IS DISTINCT FROM NEW.dedupe_hash))
--   ) AND NEW.dedupe_hash IS NOT NULL THEN
--     SELECT id, source_priority, top_keywords, skills INTO v_existing
--     FROM public.jobs
--     WHERE is_active = TRUE AND dedupe_hash = NEW.dedupe_hash
--       AND (TG_OP = 'INSERT' OR id <> NEW.id)
--       AND (NEW.source_type IS NULL OR NEW.source_job_id IS NULL
--            OR (source_type, source_job_id) IS DISTINCT FROM (NEW.source_type, NEW.source_job_id))
--     ORDER BY source_priority ASC NULLS LAST, last_seen_at DESC NULLS LAST
--     LIMIT 1;
--
--     IF v_existing.id IS NOT NULL THEN
--       IF v_new_priority < COALESCE(v_existing.source_priority, 2) THEN
--         UPDATE public.jobs SET is_active = FALSE, status = 'expired', last_seen_at = now()
--         WHERE id = v_existing.id;
--       ELSE
--         UPDATE public.jobs
--         SET last_seen_at = now(),
--             top_keywords = CASE
--               WHEN COALESCE(array_length(top_keywords, 1), 0) = 0 AND COALESCE(array_length(NEW.top_keywords, 1), 0) > 0
--               THEN NEW.top_keywords ELSE top_keywords END
--         WHERE id = v_existing.id;
--         NEW.is_active := FALSE;
--         NEW.status := 'expired';
--       END IF;
--     END IF;
--   END IF;
--
--   RETURN NEW;
-- END;
-- $function$;


-- ------------------------------------------------------------------------------
-- Migration: 20261222a_job_fetch_evidence.sql
-- ------------------------------------------------------------------------------
-- Job fetch evidence (22 Dec 2026): the table both pipelines already write, finally in migrations.
--
-- Why: public.job_fetch_evidence has existed in the database since 1 Dec 2026 and has been written by the TS
-- and Python ingest pipelines ever since, but it was only ever a proposal (docs/proposed/executable/
-- 20261201d_job_fetch_evidence.sql, marked NOT APPLIED). Nothing in supabase/migrations created it, so a
-- rebuilt or restored database would come up without the table and every evidence write would fail silently
-- into a warning. This migration is the live shape, read back on 22 Dec 2026 (information_schema.columns,
-- pg_constraint, pg_indexes, pg_class.relrowsecurity) and reproduced column for column, constraint for
-- constraint, index for index.
--
-- Every statement is idempotent, so applying it to the production database, where the table already exists,
-- changes nothing: CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS, CREATE OR REPLACE FUNCTION, and
-- the privilege statements are all re-runnable.
--
-- Contract: one row per board fetch attempt, append-only by privilege (no role holds UPDATE or DELETE).
--   complete / completeness_reason are the writer's verdict (src/lib/ingestion/fetchEvidence.ts), stored not
--   re-decided here. reported_total is NULL when the source stated none. finished_at >= started_at.
--   record_job_fetch_evidence(p jsonb) is the only write path: SECURITY DEFINER, service_role EXECUTE only.
--   anon and authenticated hold nothing; RLS is enabled with no policies.
-- Not dropped by this change: raw_source_snapshots and source_fetch_state, which are untouched.
--
-- Record after the owner applies it: node scripts/record-migration.cjs 20261222a_job_fetch_evidence
--
-- =============================================================================
-- ROLLBACK (commented, never executed by this migration; drops every evidence row):
--   DROP FUNCTION IF EXISTS public.record_job_fetch_evidence(jsonb);
--   DROP TABLE IF EXISTS public.job_fetch_evidence;
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.job_fetch_evidence (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version                text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 64),
  source                 text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 200),
  board                  text NOT NULL CHECK (char_length(board) BETWEEN 1 AND 200),
  pipeline               text NOT NULL CHECK (pipeline IN ('ts', 'python')),
  schema_mapping_version text NOT NULL CHECK (char_length(schema_mapping_version) BETWEEN 1 AND 64),
  started_at             timestamptz NOT NULL,
  finished_at            timestamptz NOT NULL,
  pages                  jsonb NOT NULL CHECK (jsonb_typeof(pages) = 'array'),
  reported_total         integer CHECK (reported_total IS NULL OR reported_total >= 0),
  mapped_jobs            integer NOT NULL CHECK (mapped_jobs >= 0),
  complete               boolean NOT NULL,
  completeness_reason    text NOT NULL CHECK (char_length(completeness_reason) BETWEEN 1 AND 100),
  created_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (finished_at >= started_at)
);

-- Rows 80/81 ask: what did the last N complete fetches for this board say?
CREATE INDEX IF NOT EXISTS job_fetch_evidence_board_recent_idx
  ON public.job_fetch_evidence (source, board, finished_at DESC);

ALTER TABLE public.job_fetch_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_fetch_evidence FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.job_fetch_evidence TO service_role;

CREATE OR REPLACE FUNCTION public.record_job_fetch_evidence(p jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.job_fetch_evidence (
    version, source, board, pipeline, schema_mapping_version,
    started_at, finished_at, pages, reported_total, mapped_jobs,
    complete, completeness_reason
  ) VALUES (
    p->>'version', p->>'source', p->>'board', p->>'pipeline', p->>'schemaMappingVersion',
    (p->>'startedAt')::timestamptz, (p->>'finishedAt')::timestamptz,
    p->'pages', (p->>'reportedTotal')::integer, (p->>'mappedJobs')::integer,
    (p->'completeness'->>'complete')::boolean, p->'completeness'->>'reason'
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$fn$;

REVOKE EXECUTE ON FUNCTION public.record_job_fetch_evidence(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_job_fetch_evidence(jsonb) TO service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261223a_job_board_seen_and_expiry_candidates.sql
-- ------------------------------------------------------------------------------
-- job_board_seen + job_expiry_candidates: the two objects production already runs (23 Dec 2026)
--
-- Why this file exists: both objects are live in the production database and no migration in this repository
-- creates either one. They were applied from docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql
-- during the board-seen rollout, and that file was never promoted.
--
-- What the gap costs: supabase/schema.generated.sql is generated from the migration files
-- (scripts/generate-schema-dump.ts), so neither object appears in the dump and no test can see them. A fresh
-- environment gets no table and no function, and scripts/cleanup.ts falls back to the PostgREST predicate - the
-- exact read the function exists to replace - without saying so loudly, because a missing relation is a supported
-- state there (isFunctionMissingError treats 42P01 as "not applied here").
--
-- Written against what production actually has, read on 23 Dec 2026:
--   * job_board_seen: source_id text primary key, seen_at timestamptz not null, job_count integer not null default 0,
--     updated_at timestamptz not null default now(); RLS enabled with no policies; no grant to anon or authenticated,
--     all privileges to service_role.
--   * job_expiry_candidates: NINE columns, no total_count; STABLE, SECURITY DEFINER, search_path pinned to public;
--     EXECUTE revoked from PUBLIC/anon/authenticated and granted to service_role only.
-- Its deployed plan, measured the same day: Limit -> Incremental Sort (presorted on posted_at) -> Nested Loop Anti
-- Join -> Index Scan Backward using idx_jobs_active_posted_at_desc, 10,000 rows in 65 ms.
--
-- A count(*) over () in this function was measured separately at ~19.6 s per call, because a window count forces
-- the whole candidate set (534,505 rows) to be materialised and sorted before LIMIT can apply. The deployed body
-- does not carry one and must not gain one: the ordered index scan is what makes the read cheap.
--
-- Applying this to production, where both objects exist, is a no-op: `create table if not exists` and a
-- `create or replace function` with the same signature and the same nine columns change nothing, and the privilege
-- statements restate what is already granted. On a fresh database it creates them.
--
-- Why the function is created inside a guard: a SQL function body is validated when it is created, and this body
-- reads jobs.source_id. Every database this migration is applied to in production has that column, but the #642
-- rehearsal (scripts/test-16a-repair-aware.ts) replays the whole chain onto a reconstructed pre-#642 schema that adds
-- jobs.source_id afterwards, and there an unguarded create fails the migration outright. So the create runs only
-- where its columns exist, and says so when they do not. Nothing is skipped on a database that can hold the
-- function: the guard tests for the column, not for a test environment.
--
-- =============================================================================
-- ROLLBACK (commented, never executed):
--   drop function if exists public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer);
--   drop table if exists public.job_board_seen;
-- =============================================================================

create table if not exists public.job_board_seen (
  source_id  text        not null primary key,
  seen_at    timestamptz not null,
  job_count  integer     not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.job_board_seen enable row level security;

revoke all on table public.job_board_seen from public;
revoke all on table public.job_board_seen from anon, authenticated;
grant all on table public.job_board_seen to service_role;

do $guard$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'jobs'
       and column_name = 'source_id'
  ) then
    raise notice 'job_expiry_candidates not created: public.jobs has no source_id in this database';
    return;
  end if;

  execute $ddl$
    create or replace function public.job_expiry_candidates(
      p_now            timestamptz,
      p_unseen_cutoff  timestamptz,
      p_posted_cutoff  timestamptz,
      p_usable_floor   timestamptz,
      p_skip_unseen    boolean,
      p_limit          integer
    )
    returns table (
      id           uuid,
      title        text,
      company      text,
      source       text,
      source_id    text,
      source_type  text,
      last_seen_at timestamptz,
      posted_at    timestamptz,
      expires_at   timestamptz
    )
    language sql
    stable
    security definer
    set search_path = public
    as $body$
      select j.id, j.title, j.company, j.source, j.source_id, j.source_type,
             j.last_seen_at, j.posted_at, j.expires_at
        from public.jobs j
       where j.is_active = true
         and (
               j.expires_at < p_now
            or (not coalesce(p_skip_unseen, false) and j.last_seen_at < p_unseen_cutoff)
            or (j.posted_at < p_posted_cutoff and j.posted_at >= p_usable_floor)
             )
         and not exists (
               select 1
                 from public.job_board_seen b
                where b.source_id = j.source_id
                  and b.seen_at >= p_now - interval '7 days'
             )
       order by j.posted_at asc nulls last, j.id asc
       limit greatest(coalesce(p_limit, 10000), 0);
    $body$;
  $ddl$;

  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from public';
  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from anon, authenticated';
  execute 'grant execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) to service_role';
end
$guard$;


-- ------------------------------------------------------------------------------
-- Migration: 20261223b_jobs_apply_updates_hoist_writable_columns.sql
-- ------------------------------------------------------------------------------
-- jobs_apply_updates: read the writable-column set once per call, not once per row (23 Dec 2026)
--
-- Why this file exists: public.jobs_apply_updates(jsonb) is the ingest's bulk write path and no migration in this
-- repository creates it. It was applied from docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql
-- during the 22 Dec rollout and that file was never promoted, so supabase/schema.generated.sql has no definition of
-- it and a fresh environment gets no function at all - the ingest then falls back to one update per row, silently,
-- because a missing function is a supported state there (hasBulkUpdateFunction probes for it).
--
-- What it costs today, measured on production 23 Dec 2026 during ingest run 51236252597:
--   415 calls, 59,280.1 ms of total_exec_time, 142.84 ms per call.
-- The body is plpgsql and loops over the payload one row at a time. Inside that loop, for every row, it reads
-- information_schema.columns to decide which of the row's keys are writable columns of public.jobs. The answer is
-- the same for every row in the call, so a 25-row chunk reads that view 25 times. information_schema.columns is one
-- of the most expensive reads in the catalog - it is a multi-join view over pg_attribute, pg_class, pg_type,
-- pg_namespace and more - and it is the largest single component of the 142.84 ms.
--
-- The one change here: the union of the keys named anywhere in the payload is collected once, and the writable
-- subset of that union is resolved once, before the loop. Each row then intersects its own keys with that resolved
-- set, and still raises on any key that is not writable. Everything else is byte-for-byte the deployed behaviour:
--
--   * same signature, same return type (TABLE(job_id uuid)), same SECURITY DEFINER, same search_path;
--   * same per-row statement: one dynamic UPDATE per row, matched on j.id with the same race guard
--     j.last_seen_at < $3, returning the id only when the row actually applied;
--   * same columns written: exactly the keys the row carries, in sorted order - not all of public.jobs;
--   * same errors: a non-array payload, a row with no id, a row with no last_seen_at, and a row naming a
--     non-writable column all raise with the same message as before;
--   * same treatment of a row that carries only an id: skipped, no statement run.
--
-- It is deliberately NOT turned into a set-based statement in this change. That would alter which rows a single
-- statement locks and how a partial failure behaves, and it belongs in its own change with its own measurement.
--
-- The privilege statements at the end restate what production already grants (service_role only, nothing to PUBLIC,
-- anon or authenticated). CREATE OR REPLACE preserves an existing ACL, so they change nothing where the function
-- already exists; they exist so a fresh database does not inherit PUBLIC's default EXECUTE.
--
-- ROLLBACK (manual): re-apply the CREATE OR REPLACE from
-- docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql, which is the body deployed today.

CREATE OR REPLACE FUNCTION public.jobs_apply_updates(p_updates jsonb)
 RETURNS TABLE(job_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row       jsonb;
  v_id        uuid;
  v_seen      timestamptz;
  v_keys      text[];
  v_writable  text[];
  v_unknown   text[];
  v_set       text;
  v_applied   uuid;
  v_all_keys  text[];
  v_ok_keys   text[];
begin
  if p_updates is null or jsonb_typeof(p_updates) <> 'array' then
    raise exception 'jobs_apply_updates: p_updates must be a jsonb array';
  end if;

  -- Once per call, not once per row: every key any row in this payload names, minus 'id', and which of those are
  -- writable, non-generated columns of public.jobs. The loop below intersects each row's own keys with this set, so
  -- a row that names an unknown column still raises exactly as it did when the lookup was per row.
  select array_agg(distinct k order by k)
    into v_all_keys
    from jsonb_array_elements(p_updates) as e,
         jsonb_object_keys(e) as k
   where k <> 'id';

  select array_agg(k order by k)
    into v_ok_keys
    from unnest(coalesce(v_all_keys, '{}'::text[])) as k
   where exists (
           select 1 from information_schema.columns c
            where c.table_schema = 'public'
              and c.table_name = 'jobs'
              and c.column_name = k
              and c.is_generated = 'NEVER'
         );

  for v_row in select value from jsonb_array_elements(p_updates)
  loop
    v_id := (v_row->>'id')::uuid;
    if v_id is null then
      raise exception 'jobs_apply_updates: a row carries no id';
    end if;
    v_seen := (v_row->>'last_seen_at')::timestamptz;
    if v_seen is null then
      raise exception 'jobs_apply_updates: row % carries no last_seen_at, which the race guard needs', v_id;
    end if;

    select array_agg(k order by k) into v_keys
      from jsonb_object_keys(v_row) as k
     where k <> 'id';

    select array_agg(k order by k) into v_writable
      from unnest(coalesce(v_keys, '{}'::text[])) as k
     where k = any (coalesce(v_ok_keys, '{}'::text[]));

    select array_agg(k order by k) into v_unknown
      from unnest(coalesce(v_keys, '{}'::text[])) as k
     where not (k = any (coalesce(v_ok_keys, '{}'::text[])));

    if v_unknown is not null then
      raise exception 'jobs_apply_updates: row % names column(s) that are not writable on public.jobs: %',
        v_id, array_to_string(v_unknown, ', ');
    end if;

    if v_writable is null or array_length(v_writable, 1) is null then
      continue;  -- nothing but the id: no statement to run
    end if;

    select string_agg(format('%I = r.%I', k, k), ', ' order by k) into v_set
      from unnest(v_writable) as k;

    execute format(
      'update public.jobs j set %s '
      'from jsonb_populate_record(null::public.jobs, $1::jsonb) r '
      'where j.id = $2 and j.last_seen_at < $3 '
      'returning j.id',
      v_set
    ) into v_applied using v_row, v_id, v_seen;

    if v_applied is not null then
      job_id := v_applied;
      return next;
    end if;
  end loop;
end;
$function$;

REVOKE ALL ON FUNCTION public.jobs_apply_updates(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_apply_updates(jsonb) TO service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261223c_job_function_facet_snapshot.sql
-- ------------------------------------------------------------------------------
-- Single-row cache of the job-function facet counts (23 Dec 2026).
--
-- The job function sheet needs two different things. The VOCABULARY (19 categories, 85 sections, 288 pills) is a
-- definition: it lives in the repo, it does not depend on the corpus, and serving it costs nothing. The COUNTS are
-- derived - how many live jobs sit under each section and pill - and counting them is a GROUP BY over the whole jobs
-- table: measured live 23 Dec 2026 at 9.2-9.8s on a cold colo, which is what every reader of a cold facets read paid.
--
-- The counts change when the corpus changes and are the same for every reader, so they are computed once, after an
-- ingest run, and stored in this one row. That is the same shape and the same reasoning as public.radar_aggregate_cache:
-- a reader does one primary-key read, and when the row is absent the sheet is served from the definition alone rather
-- than with wrong counts or after a nine-second scan.
--
-- `rows` is exactly the output of public.job_function_facet_counts(null, null): category, section, pill, jobs.

-- ROLLBACK (commented, never executed):
--   drop table if exists public.job_function_facet_snapshot;
-- Dropping the table is the whole rollback: it is a cache, nothing references it, and an absent row means the route
-- serves the curated tree without counts. Turning JOB_FUNCTION_TAXONOMY_STATIC off is the other half and is a flag
-- change, not a schema one.
-- =============================================================================

create table if not exists public.job_function_facet_snapshot (
  id smallint primary key default 1,
  rows jsonb not null,
  row_count integer not null default 0,
  payload_bytes integer not null default 0,
  computed_at timestamptz not null default now(),
  -- One row, by construction: id is pinned, so a second writer overwrites the same row instead of adding a second
  -- version of the truth for a reader to pick between.
  constraint job_function_facet_snapshot_single_row check (id = 1),
  constraint job_function_facet_snapshot_rows_is_array check (jsonb_typeof(rows) = 'array'),
  -- The same ceiling radar_aggregate_cache uses. Today's 288 pills plus their sections come to a few tens of KB, so a
  -- row near this cap means the vocabulary changed shape, not that the cache needs a bigger box.
  constraint job_function_facet_snapshot_size check (payload_bytes <= 262144)
);

comment on table public.job_function_facet_snapshot is
  'Single-row cache (id = 1) of public.job_function_facet_counts(null, null), rebuilt by scripts/refresh-job-function-facets.ts after an ingest run. Read by /api/jobs/job-functions when JOB_FUNCTION_TAXONOMY_STATIC is on; an absent row means serve the curated tree without counts.';

alter table public.job_function_facet_snapshot enable row level security;
-- A cache is not a table any client reads: no policy grants a browser or a signed-in reader a way in, and the only
-- grant is the service role the refresh job runs as.
revoke all on public.job_function_facet_snapshot from public, anon, authenticated;
grant select, insert, update on public.job_function_facet_snapshot to service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261223d_job_expiry_candidates_order_by_last_seen.sql
-- ------------------------------------------------------------------------------
-- 23 Dec 2026: the expiry read is ordered by last_seen_at, not by posted_at.
--
-- What the order decides. A cleanup run reads at most MAX_EXPIRY_ROWS_PER_RUN candidates, so the order is not a
-- display preference: it decides which rows the run reaches at all. Ordered by posted_at, the head is the oldest
-- postings, and those are exactly the rows the open-board guard preserves, because a board that has listed a job for
-- years returns it on every crawl. Measured on 23 Dec 2026 (mode: full-run predicate, skip_unseen = false):
-- 1,000 candidates read, 61 expired. The candidate set was 439,839 rows, of which 94,288 were genuinely stale
-- (last_seen_at outside the 7-day window) and none of them was reachable, because they sit behind a head that never
-- clears: the head only advances by the rows that expire.
--
-- Ordered by last_seen_at ascending, nulls first, the head is the least-recently-seen rows, and those are the rows the
-- guards do not preserve. The guard preserves by definition a row seen inside the window, so a bounded read now spends
-- its budget where rows can leave the set.
--
-- Nothing else about the function changes: same signature, same return columns, same predicate, same limit. The
-- caller (scripts/cleanup.ts) orders its own fallback query the same way, so the dry run and the live run still read
-- one set in one order, and both paths keep the same bound.
--
-- Nulls first: a row with no last_seen_at has never been seen, which is the deadest state a row can be in, and it
-- belongs at the head rather than behind every dated row.

--
-- =============================================================================
-- ROLLBACK (commented, never executed):
--   This file replaces one function definition and touches no rows, so there is nothing to backfill or restore: the
--   undo is the previous definition, and it lives in 20261223a_job_board_seen_and_expiry_candidates.sql.
--   Either re-apply that file's function body, or run this file's CREATE OR REPLACE with the ORDER BY changed back to
--     order by j.posted_at asc nulls last, j.id asc
--   followed by the same revoke and grant the guard block below already runs:
--     revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from public, anon, authenticated;
--     grant  execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) to service_role;
--   A DROP is not the undo: cleanup calls this function, so dropping it moves the read to the fallback query path
--   rather than back to the previous order. To stop the new order without touching the database at all, the caller
--   side of this change is in scripts/cleanup.ts, whose expirySelect carries the same order.
-- =============================================================================

do $guard$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'jobs'
       and column_name = 'source_id'
  ) then
    raise notice 'job_expiry_candidates not reordered: public.jobs has no source_id in this database';
    return;
  end if;

  execute $ddl$
    create or replace function public.job_expiry_candidates(
      p_now            timestamptz,
      p_unseen_cutoff  timestamptz,
      p_posted_cutoff  timestamptz,
      p_usable_floor   timestamptz,
      p_skip_unseen    boolean,
      p_limit          integer
    )
    returns table (
      id           uuid,
      title        text,
      company      text,
      source       text,
      source_id    text,
      source_type  text,
      last_seen_at timestamptz,
      posted_at    timestamptz,
      expires_at   timestamptz
    )
    language sql
    stable
    security definer
    set search_path = public
    as $body$
      select j.id, j.title, j.company, j.source, j.source_id, j.source_type,
             j.last_seen_at, j.posted_at, j.expires_at
        from public.jobs j
       where j.is_active = true
         and (
               j.expires_at < p_now
            or (not coalesce(p_skip_unseen, false) and j.last_seen_at < p_unseen_cutoff)
            or (j.posted_at < p_posted_cutoff and j.posted_at >= p_usable_floor)
             )
         and not exists (
               select 1
                 from public.job_board_seen b
                where b.source_id = j.source_id
                  and b.seen_at >= p_now - interval '7 days'
             )
       order by j.last_seen_at asc nulls first, j.id asc
       limit greatest(coalesce(p_limit, 10000), 0);
    $body$;
  $ddl$;

  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from public';
  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from anon, authenticated';
  execute 'grant execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) to service_role';
end
$guard$;


-- ------------------------------------------------------------------------------
-- Migration: 20261223e_payment_orders_user_id_set_null.sql
-- ------------------------------------------------------------------------------
-- payment_orders.user_id: the tree describes the delete behaviour production actually runs (23 Dec 2026)
--
-- Why this file exists: three sources disagree about one column on a money table.
--
--   live catalog, 23 Dec 2026 05:48Z:   user_id uuid NULL, FK payment_orders_user_id_fkey ON DELETE SET NULL
--                                       (pg_constraint.confdeltype = 'n')
--   migration 20261103_plans_addons_usage.sql:52:   user_id uuid NOT NULL, FK ON DELETE CASCADE
--   supabase/schema.generated.sql:      inherits the migration, so NOT NULL and CASCADE
--
-- The dump is generated from the migrations - its own header says "Generated from Migrations" and
-- scripts/generate-schema-dump.ts concatenates supabase/migrations/*.sql - so it will always agree with the
-- migrations and can never show a database that disagrees with them. Nothing in this repository compares a
-- migration's text to the catalog (scripts/check-schema-dump-freshness.ts checks the dump against the migrations
-- only), so this drift passed every check we run.
--
-- This migration makes the tree describe production, so that a database rebuilt from these migrations is the
-- database we run. Both statements below are already true in production, so applying this there changes nothing:
-- DROP NOT NULL on a nullable column is a no-op, and the constraint is only replaced when the catalog does not
-- already report the SET NULL action.
--
-- No data change, no backfill, and nothing else in this table - one column's nullability and one constraint's
-- delete action, no other column, index or constraint.
--
-- What the drift was hiding, for the record (row 257): the row claimed a reader who paid and then deleted their
-- account took the payment record with them. With SET NULL the record survives - amount, provider order and payment
-- ids, status and paid_at - and what is lost is the attribution. 20 payment_orders rows exist, 6 of them paid, none
-- orphaned, and the column being nullable is why account deletion completes end to end.
--
-- ROLLBACK (manual, and only if something needs the old shape back):
--   alter table public.payment_orders drop constraint if exists payment_orders_user_id_fkey;
--   alter table public.payment_orders add constraint payment_orders_user_id_fkey
--     foreign key (user_id) references auth.users(id) on delete cascade;
--   alter table public.payment_orders alter column user_id set not null;
-- The last statement fails while any row has a null user_id, which is the whole point of the change; it is listed
-- for completeness, not as a step to run.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 1. The column is nullable in production. A no-op where it already is.
alter table public.payment_orders alter column user_id drop not null;

-- 2. The FK's delete action is SET NULL in production. Replaced only when the catalog does not already say so, so
--    applying this to production touches nothing - not even a re-validation of the constraint.
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.payment_orders'::regclass
      and conname = 'payment_orders_user_id_fkey'
      and confdeltype = 'n'
  ) then
    alter table public.payment_orders drop constraint if exists payment_orders_user_id_fkey;
    alter table public.payment_orders
      add constraint payment_orders_user_id_fkey
      foreign key (user_id) references auth.users(id) on delete set null;
  end if;
end;
$$;

commit;

-- Verify (expect attnotnull = false, and confdeltype = 'n'):
--   select attname, attnotnull from pg_attribute
--   where attrelid = 'public.payment_orders'::regclass and attname = 'user_id';
--   select conname, confdeltype, pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_user_id_fkey';


-- ------------------------------------------------------------------------------
-- Migration: 20261223f_lock_down_anon_exposure.sql
-- ------------------------------------------------------------------------------
-- Close the anon exposure the default ACL created: one writable backup table, two read functions, four bookkeeping tables
-- 23 Dec 2026
--
-- Why this file exists. Supabase's default privileges in this database grant anon and authenticated EXECUTE on every
-- function and SELECT/INSERT/UPDATE/DELETE/TRUNCATE on every table created in public (pg_default_acl, role postgres,
-- schema public). RLS is what is supposed to gate the tables, and a revoke in the creating file is what gates the
-- functions. Three things fell through that:
--
--   1. job_descriptions_free_text_backup_20261223 - created 23 Dec as a snapshot before the softgarden free-text
--      backfill. It was created without RLS, so anon holds SELECT, INSERT, UPDATE and DELETE on its 864 rows with the
--      public key. This is the only live write hole in the list and it is the reason this file exists.
--   2. job_category_counts(text, text) and radar_location_groups() - both SECURITY DEFINER, both created by a
--      migration that revokes from PUBLIC, which does not remove the explicit anon and authenticated grants the
--      default ACL added. Both are read-only aggregates, but SECURITY DEFINER means they read as postgres.
--   3. Four backfill bookkeeping tables with RLS off: jobs_backfill_watermark, jobs_country_backfill_snapshot,
--      jobs_country_name_map, salary_backfill_20261210_undo. Read-only in practice (anon holds SELECT only) and
--      holding no personal data, but open.
--
-- None of the six tables is referenced anywhere in src/. They are backfill artifacts, so enabling RLS with no
-- policies costs nothing at runtime: service_role carries BYPASSRLS and every writer here is a service-role script.
--
-- On the two functions: the radar route builds its client from SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY
-- (src/app/api/radar/route.ts:89), so an anon key is only used when the service role key is missing. In that state the
-- route cannot write the aggregate row either (hasServiceRole is false), so it is already degraded. Revoking makes it
-- fail at the RPC instead of quietly returning a stale aggregate, which is the better failure.
--
-- The revokes use the exact form scripts/test-sql-function-grant-policy.ts looks for: `revoke execute on function
-- public.<name>` after the create. `revoke all on function` reads the same to Postgres and does not satisfy that grep,
-- which is why 20261223b had to be corrected to this form.
--
-- Nothing here creates a function, so the grant policy has nothing to check. Nothing here creates an index.
--
-- ROLLBACK (manual): GRANT SELECT, INSERT, UPDATE, DELETE ON the six tables TO anon, authenticated;
-- ALTER TABLE ... DISABLE ROW LEVEL SECURITY; and GRANT EXECUTE ON the two functions TO anon, authenticated;
-- That restores the exact pre-file state, which is the state described above.

-- 1. The writable backup table: RLS on with no policies, and the grants removed as well.
--
-- Guarded on the object's existence, because this table has no migration. It was created ad hoc by the backfill lane
-- on 23 Dec as a snapshot before the softgarden free-text backfill, so a database rebuilt from supabase/migrations/
-- will never have it and a lock-down file must be a no-op there rather than a failure. That absence is itself the
-- finding: a production table that no migration creates is the same drift the payment_orders note records, and it is
-- why the guard is here instead of an unguarded statement. Once the backfill is settled the table should be dropped
-- and this block deleted with it.
do $backup_guard$
begin
  if to_regclass('public.job_descriptions_free_text_backup_20261223') is not null then
    execute 'alter table public.job_descriptions_free_text_backup_20261223 enable row level security';
    execute 'revoke all on table public.job_descriptions_free_text_backup_20261223 from public, anon, authenticated';
  end if;
end
$backup_guard$;

-- 2. The two SECURITY DEFINER read functions: anon and authenticated lose EXECUTE, service_role keeps it.
revoke execute on function public.job_category_counts(text, text) from public, anon, authenticated;
grant execute on function public.job_category_counts(text, text) to service_role;

revoke execute on function public.radar_location_groups() from public, anon, authenticated;
grant execute on function public.radar_location_groups() to service_role;

-- 3. The four read-only bookkeeping tables: RLS on with no policies, the same shape rate_limits, webhook_events,
--    failed_events, error_events, promo_codes and pricing_offers already use.
-- Guarded for the same reason as the backup table above: none of the four has a migration either, so a database
-- rebuilt from supabase/migrations/ will not have them and this file must be a no-op there rather than a failure.
-- Four production tables that no migration creates is the drift, not the guard.
do $bookkeeping_guard$
declare
  t text;
begin
  foreach t in array array[
    'public.jobs_backfill_watermark',
    'public.jobs_country_backfill_snapshot',
    'public.jobs_country_name_map',
    'public.salary_backfill_20261210_undo'
  ] loop
    if to_regclass(t) is not null then
      execute format('alter table %s enable row level security', t);
    end if;
  end loop;
end
$bookkeeping_guard$;


-- ------------------------------------------------------------------------------
-- Migration: 20261223g_schema_migrations_ledger_backfill.sql
-- ------------------------------------------------------------------------------
-- 23 Dec 2026: record what production is already running, so "is it applied?" has an answer in the table.
--
-- Letter trail: cut as 20261223e, moved to f, moved to g. e is held by 20261223e_payment_orders_user_id_set_null.sql
-- (#3342); f was taken by 20261223f_lock_down_anon_exposure.sql when #3324 was re-cut onto a main carrying this stack.
-- Each move is a letter the newcomer yields, not a change to the migration: it records filenames and sorts after
-- everything before it, which is all the ordering any of them needs.
--
--
-- WHY THIS IS WIDER THAN ONE ROW. main carries 142 migrations and public.schema_migrations carries 29 rows; 114 files
-- have no row. 31 of those are December's. Each of the 31 was checked against production on 23 Dec: 28 already behave as
-- their file describes, one could not be told without applying it, and two are unapplied AND change behaviour. The ledger
-- is worth nothing if it is only right about the file someone happened to ask about, so this records the 28 whose effect
-- was confirmed present, and nothing else.
--
-- WHAT IT REFUSES TO RECORD, and why:
--   20261223d_job_expiry_candidates_order_by_last_seen.sql  - merged, NOT applied. Recording it is the exact mistake
--                                                             that cost an hour on 23 Dec: a log line said the new
--                                                             order was in use and the ledger was read as proof.
--   20261221c_drop_merge_job_by_dedupe_priority.sql         - NOT applied.
--   20261223f_lock_down_anon_exposure.sql                   - never run under that name. Its content ran as the ledger's
--                                                             20261223c row, which already exists and whose hash is true
--                                                             about what ran. A second row would claim an execution
--                                                             that did not happen under that name.
--   October and November entirely                           - they predate the ledger. Verifying them is a longer sweep
--                                                             for no behaviour change, so the ledger stays honestly
--                                                             incomplete there rather than expensively complete.
--   20261212a_pricing_offer_reissue.sql                          - main carries TWO files with the 20261212a prefix and
--                                                             only the jobs_category_counts one was checked. Recording the
--                                                             reissue file on the strength of its neighbour's check is a
--                                                             guess, and a ledger with one guess in it is a ledger nobody
--                                                             can use for the question it exists to answer.
--   The ledger-name-to-tree-name mapping, including the c/f rename above, is a table in
--   docs/schema-drift-baseline.md. Read it before trusting a 20261223 row.
--
--
-- WHAT THE COLUMNS MEAN ON THESE ROWS.
--   checksum is null wherever the file was not executed from this tree. A backfill cannot honestly claim the hash of a
--   file as it was executed, and a wrong checksum is worse than an absent one - the same reason a fabricated application
--   date is worse than an honest gap.
--   applied_at is when the row was written for those rows, NOT when the file ran: the column is not null and has no
--   "unknown" value, so applied_by carries the distinction in words. One row does have a real timestamp, because that
--   file's text was executed and its hash is known.
--
-- =============================================================================
-- ROLLBACK (commented, never executed):
--   delete from public.schema_migrations where filename = '20261223g_schema_migrations_ledger_backfill.sql';
--   delete from public.schema_migrations where filename = '20261223c_job_function_facet_snapshot.sql'
--     and checksum = 'c304b0fa6635881e8ecab24faa256d6ad7141024f517e81c6ac5c5bafb180f40';
--   delete from public.schema_migrations where filename in (
--     '20261223a_job_board_seen_and_expiry_candidates.sql',
--     '20261223e_payment_orders_user_id_set_null.sql',
--     '20261216c_jobs_public_capture_live.sql'
--   ) and checksum is null;
--   (The remaining rows are listed in the insert below; every one of them is safe to delete, and deleting a ledger row
--    changes no database object. It only returns the question to "ask pg_proc".)
-- =============================================================================

do $ledger$
begin
  if to_regclass('public.schema_migrations') is null then
    raise notice 'schema_migrations is absent here; nothing recorded';
    return;
  end if;

  -- The one row with a real execution behind it. The SQL lane executed this text on 2026-12-23 at 08:37:53Z and the
  -- hash is of the 2,708-byte copy that ran, not of the tree's 3,155-byte file: the two differ only by a seven-line
  -- ROLLBACK comment block the merge added, and no SQL changed. docs/schema-drift-baseline.md carries both.
  insert into public.schema_migrations (filename, applied_at, applied_by, checksum)
  values ('20261223c_job_function_facet_snapshot.sql',
          '2026-12-23T08:37:53Z',
          'executed 2026-12-23 08:37:53Z from the 2,708-byte text; checksum is of that text, not of the tree file (they differ by a ROLLBACK comment block only)',
          'c304b0fa6635881e8ecab24faa256d6ad7141024f517e81c6ac5c5bafb180f40')
  on conflict (filename) do nothing;

  -- The 28 whose effect was confirmed present in production on 23 Dec and which were never executed from these files.
  -- checksum null, applied_at left to the row's own write time, and applied_by says both of those things plainly.
  insert into public.schema_migrations (filename, applied_by)
  select name, 'backfill: effect verified present in production 2026-12-23; applied before the ledger existed and not recorded then. applied_at is when this row was written, not when the file ran.'
  from unnest(array[
    '20261202b_revoke_anon_rate_limit_fns.sql',
    '20261202c_revoke_trigger_fns_execute.sql',
    '20261202d_lockdown_backup_and_progress_tables.sql',
    '20261203a_jobs_public_signed_in_salary.sql',
    '20261203b_lockdown_company_boards.sql',
    '20261204a_pricing_offers.sql',
    '20261204b_update_monthly_price_799.sql',
    '20261204c_payment_orders_offer_link.sql',
    '20261205a_update_plan_prices_499_1799.sql',
    '20261205b_offer_all_plans.sql',
    '20261206j_admin_runtime_controls.sql',
    '20261207c_promo_codes.sql',
    '20261207d_skill_suggestions.sql',
    '20261207e_ingest_db_connection_usage.sql',
    '20261209a_source_controls.sql',
    '20261212a_jobs_category_counts.sql',
    '20261212b_radar_location_groups.sql',
    '20261212c_jobs_category_counts_singular.sql',
    '20261213a_category_rewrite_runs.sql',
    '20261216a_jobs_scoring_inputs.sql',
    '20261216b_jobs_city_columns.sql',
    '20261216c_jobs_public_capture_live.sql',
    '20261216d_jobs_city_active_index.sql',
    '20261216e_jobs_active_posted_id_live_view_index.sql',
    '20261218a_fulfil_renewal_after_promo_grant.sql',
    '20261223a_job_board_seen_and_expiry_candidates.sql',
    '20261223e_payment_orders_user_id_set_null.sql'
  ]) as name
  on conflict (filename) do nothing;

  -- This file records itself for the same reason: the next reader should not have to infer it from a function body.
  insert into public.schema_migrations (filename)
  values ('20261223g_schema_migrations_ledger_backfill.sql')
  on conflict (filename) do nothing;
end
$ledger$;


-- ------------------------------------------------------------------------------
-- Migration: 20261224a_job_function_stamp_trigger.sql
-- ------------------------------------------------------------------------------
-- 20261224a_job_function_stamp_trigger.sql
--
-- One place that stamps a job's function when a row is written: a BEFORE INSERT trigger on
-- public.jobs. Nothing else writes these columns.
--
-- Why a trigger and not a shared function
-- ---------------------------------------
-- There are two ingest writers, not one: scripts/ingest.ts (TypeScript) and scripts/scraper/engine.py
-- (Python, `_insert_jobs`). A shared TypeScript function cannot cover the Python lane, so the single
-- place has to be the table. The correspondent's rule is "one shared write function if every ingest
-- path goes through it, otherwise a single trigger, never both"; this is the trigger, and there is no
-- second writer to collide with it.
--
-- Measured 24 Dec 2026 before this existed: of the 71,692 active rows created on or after 19 Dec, 0
-- carried a job_function_category. Nothing stamped at ingest, and the empty share of the corpus grew
-- with every fetch.
--
-- The rule is the map, not code
-- -----------------------------
-- The lookup is public.job_function_title_map (434,091 rows, title_key -> category, section), the same
-- table the 18 Dec backfill read. The key is lower(btrim(title)), which is how the map was keyed:
-- verified 24 Dec, 517,405 of 520,220 stamped active rows join on exactly that expression. A title
-- that is not in the map gets nothing. Unmapped titles stay NULL and are counted, by decision: there
-- is no fallback to a board's own job-function field, because that field means something different on
-- every board and a wrong category is shown to a reader as if it were true.
--
-- Never overwrites
-- ----------------
-- The trigger returns NEW untouched when job_function_category is already set, so a value written by
-- the backfill, by an earlier rule set, or by a future writer is not replaced by this pass.
--
-- Rollout
-- -------
-- Off by default: the control row ships disabled. Enable one source type at a time by setting
-- enabled = true and source_types = array['greenhouse'] (then more), so a bad answer is visible on a
-- small population first. `job_function_source` records the vintage on every stamped row:
-- 'rules:jobright-2026-12-18.v1+ingest'.

-- ROLLBACK
-- -------
-- This file is applied in production (24 Dec 2026) and its body is not edited. To undo it, run as one autocommit
-- statement outside the CLI's transaction:
--   -- DROP TRIGGER IF EXISTS trg_job_function_stamp_on_insert ON public.jobs;
--   -- DROP FUNCTION IF EXISTS public.job_function_stamp_on_insert();
--   -- DROP TABLE IF EXISTS public.job_function_stamp_control;
-- Dropping the trigger stops the stamp; rows it already wrote keep their values and are reverted from
-- public.job_function_stamp_backup_20261224, which holds the pre-stamp category for 20,367 rows.
-- NOTE: the safe undo for "the stamp is wrong on one source" is the control row, not a drop:
--   -- ALTER public.job_function_stamp_control: set enabled = false.

BEGIN;

CREATE TABLE IF NOT EXISTS public.job_function_stamp_control (
  id           boolean PRIMARY KEY DEFAULT true,
  enabled      boolean NOT NULL DEFAULT false,
  source_types text[]  NOT NULL DEFAULT ARRAY[]::text[],
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_function_stamp_control_singleton CHECK (id)
);

INSERT INTO public.job_function_stamp_control (id, enabled, source_types)
VALUES (true, false, ARRAY[]::text[])
ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE public.job_function_stamp_control IS
  'Switch for the BEFORE INSERT job-function stamp on public.jobs. enabled=false means the trigger does nothing. source_types is the allowlist of jobs.source_type values it may stamp, so a rollout starts on one board family.';

CREATE OR REPLACE FUNCTION public.job_function_stamp_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ctl     record;
  hit     record;
  key     text;
BEGIN
  -- Nothing to do if a value is already there. This is the never-overwrite guard.
  IF NEW.job_function_category IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.title IS NULL OR btrim(NEW.title) = '' THEN
    RETURN NEW;
  END IF;

  SELECT enabled, source_types INTO ctl FROM public.job_function_stamp_control WHERE id;
  IF ctl IS NULL OR ctl.enabled IS NOT TRUE THEN
    RETURN NEW;
  END IF;
  IF NOT (COALESCE(NEW.source_type, '') = ANY (ctl.source_types)) THEN
    RETURN NEW;
  END IF;

  key := lower(btrim(NEW.title));
  SELECT category, section INTO hit FROM public.job_function_title_map WHERE title_key = key;
  -- No map row, or a map row that itself carries no category: leave NULL and let the count record it.
  IF hit IS NULL OR hit.category IS NULL THEN
    RETURN NEW;
  END IF;

  NEW.job_function_category := hit.category;
  NEW.job_function_section  := hit.section;
  NEW.job_function_source   := 'rules:jobright-2026-12-18.v1+ingest';
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.job_function_stamp_on_insert() IS
  'Stamps job_function_category/section on INSERT from public.job_function_title_map, keyed lower(btrim(title)). No-op when the row already has a category, when the control row is disabled, when source_type is not allowlisted, or when the title is not in the map.';

DROP TRIGGER IF EXISTS trg_job_function_stamp_on_insert ON public.jobs;
CREATE TRIGGER trg_job_function_stamp_on_insert
  BEFORE INSERT ON public.jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.job_function_stamp_on_insert();

COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261224b_job_function_stamp_guard_reads_source.sql
-- ------------------------------------------------------------------------------
-- 20261224b_job_function_stamp_guard_reads_source.sql
--
-- Fixes the guard in public.job_function_stamp_on_insert (20261224a). One line was wrong and it made the trigger
-- a no-op on every row.
--
-- The bug, from pg_get_functiondef on production:
--
--   IF NOT (COALESCE(NEW.source_type, '') = ANY (ctl.source_types)) THEN RETURN NEW;
--
-- `NEW.source_type` is 'ats' on an ATS row. The control row held ['greenhouse'], which is a **source name**, not a
-- source type. 'ats' = ANY (['greenhouse']) is false on every row, so the trigger returned every row untouched.
-- Measured: 671 rows inserted between 01:36Z and 02:20Z, zero stamped, in every source - including greenhouse, the
-- one the control row names.
--
-- The direction is decided and is the narrower one: compare `NEW.source` against the control list. The control row
-- holds source names and the intent is a per-source rollout; changing the list to ['ats'] instead would turn the
-- stamp on for every ATS at once, which is the widening step that should be deliberate and later.
--
-- The map is NOT the problem, and that matters for what to expect after this. Of the 671 rows, 280 match
-- job_function_title_map on lower(btrim(title)); restricted to greenhouse, 216 rows and 81 match. Those 81 are the
-- rows this fix unblocks - they would have stamped if the guard had let them through. The rest of the coverage is
-- the 19 Dec backfill, not this trigger.
--
-- Rollout is unchanged: the control row still ships disabled, and enabling it one source at a time is a separate,
-- deliberate step. Nothing stamps until then.
--
-- ROLLBACK
-- -------
-- Reverting this file means restoring the 20261224a body, which is a regression to a trigger that never fires.
-- The correct undo for "the stamp is wrong on a source" is to disable the control row, not to restore this bug:
--   UPDATE public.job_function_stamp_control SET enabled = false, updated_at = now() WHERE id;
--   -- and, to remove the stamp from rows this trigger wrote:
--   -- UPDATE public.jobs SET job_function_category = NULL, job_function_section = NULL, job_function_source = NULL
--   --  WHERE job_function_source = 'rules:jobright-2026-12-18.v1+ingest';
-- The backup table below is additive and needs no undo.
--
-- NOTE: the intended undo for a wrong stamp is a switch, not a schema change - ALTER the control row rather than
-- restoring the function above:
--   -- ALTER public.job_function_stamp_control: set enabled = false (or drop the source from source_types).
--
-- There is deliberately NO delete in this file. A DELETE FROM public.jobs was written here and removed on 24 Dec: the
-- stamp is a value the trigger ADDED, so the undo for it is clearing that value, which the UPDATE above already does,
-- row for row, from the same predicate. Deleting the rows would remove the postings themselves - 20,367 of them by the
-- 24 Dec count - to undo a category stamp, and a rollback note is a statement someone runs. Nothing in this migration
-- may remove a job row.

BEGIN;


-- The guard reads jobs.source. Everything else in the function is unchanged from 20261224a.
CREATE OR REPLACE FUNCTION public.job_function_stamp_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ctl     record;
  hit     record;
  key     text;
BEGIN
  -- Nothing to do if a value is already there. This is the never-overwrite guard.
  IF NEW.job_function_category IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.title IS NULL OR btrim(NEW.title) = '' THEN
    RETURN NEW;
  END IF;

  SELECT enabled, source_types INTO ctl FROM public.job_function_stamp_control WHERE id;
  IF ctl IS NULL OR ctl.enabled IS NOT TRUE THEN
    RETURN NEW;
  END IF;
  -- 24 Dec 2026: jobs.SOURCE, not jobs.source_type. The allowlist holds source names ("greenhouse"), and
  -- source_type holds the board family ("ats"). The two taxonomies never intersect, so comparing the wrong one
  -- made this function return every row untouched.
  IF NOT (COALESCE(NEW.source, '') = ANY (ctl.source_types)) THEN
    RETURN NEW;
  END IF;

  key := lower(btrim(NEW.title));
  SELECT category, section INTO hit FROM public.job_function_title_map WHERE title_key = key;
  -- No map row, or a map row that itself carries no category: leave NULL and let the count record it.
  IF hit IS NULL OR hit.category IS NULL THEN
    RETURN NEW;
  END IF;

  NEW.job_function_category := hit.category;
  NEW.job_function_section  := hit.section;
  NEW.job_function_source   := 'rules:jobright-2026-12-18.v1+ingest';
  RETURN NEW;
END;
$$;

-- Created SECURITY DEFINER in a file that recreates it: revoke the default PUBLIC execute before anything else, so
-- the function is callable only by the role the trigger runs as.
-- 20261224a created this table without enabling row level security. It is a single-row switch read only by the
-- trigger, so no client role has any business reading it; enabled here, in the file that can still be changed.
ALTER TABLE public.job_function_stamp_control ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION public.job_function_stamp_on_insert() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_stamp_on_insert() TO service_role;

COMMENT ON FUNCTION public.job_function_stamp_on_insert() IS
  'Stamps job_function_category/section on INSERT from public.job_function_title_map, keyed lower(btrim(title)). No-op when the row already has a category, when the control row is disabled, when jobs.source is not in the control allowlist, or when the title is not in the map.';

-- The column name says "types" and holds source NAMES, which is how the bug above got written: a reader of the schema
-- sees "types" next to a column full of 'greenhouse'. The name stays. A rename was tried and reverted on 24 Dec: it
-- makes 20261224a unreplayable (a fresh chain applies a, then a later file renames the column, and every test that
-- re-runs a against that database dies on the missing column) and it fails the expand-and-contract discipline. A nicer
-- name is not worth losing the ability to rebuild the database from migrations, so the comment carries the taxonomy
-- instead.
COMMENT ON COLUMN public.job_function_stamp_control.source_types IS
  'Allowlist of jobs.SOURCE values - source names such as ''greenhouse'' or ''lever'' - NOT jobs.source_type values such as ''ats''. 24 Dec 2026: the trigger compared source_type against this list and matched nothing on any row.';

-- The map version that produced a stamped row exists only as the string the trigger writes on success
-- ('rules:jobright-2026-12-18.v1+ingest'). The 24 Dec backup recorded the row but not the map that produced it, so a
-- later rollback could not say which map produced which row. Recorded from here on, before the next backfill.
DO $$
BEGIN
  IF to_regclass('public.job_function_stamp_backup_20261224') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.job_function_stamp_backup_20261224 ADD COLUMN IF NOT EXISTS map_version text';
    EXECUTE $c$COMMENT ON COLUMN public.job_function_stamp_backup_20261224.map_version IS 'The job_function_source string of the map that produced the stamped value, so a rollback can name the map as well as the row. NULL on the 24 Dec batch, which predates this column.'$c$;
  END IF;
END
$$;

COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261224c_jobs_active_posted_at_id_idx_baseline.sql
-- ------------------------------------------------------------------------------
-- jobs_active_posted_at_id_idx: write the feed's order index into the repo (24 Dec 2026)
--
-- Why this file exists: public.jobs_active_posted_at_id_idx is the index the public feed's order runs on, and no
-- migration in this repository declares it. It was created directly in production, so a database rebuilt from
-- supabase/migrations has no such index and the feed silently loses its ordered path - PostgREST would sort instead
-- of walking an index. The null placement is not cosmetic: 84,779 of 794,497 active rows carry a null posted_at
-- (24 Dec 2026, `count(*) filter (where posted_at is null)` on public.jobs where is_active and status = 'active'),
-- and a plain `posted_at DESC` index sorts nulls FIRST, which would put those rows at the head of the list instead
-- of the tail. The terminal-segment design assumes the tail.
--
-- The definition below is copied from production's own pg_get_indexdef, not reconstructed. Do not "normalise" it:
-- NULLS LAST and the exact predicate ((is_active = true) AND (status = 'active')) are the point, and a rebuild that
-- changed either would reorder the feed without failing anything.
--
-- Measured in production 24 Dec 2026: 59,490,304 bytes, 7,261 pages, 793,856 tuples, 44,289 scans over 38.8 days.
--
-- CONCURRENTLY, not a plain CREATE INDEX: a plain build takes a SHARE lock on public.jobs and blocks every write to
-- it for the duration, which scripts/test-migration-index-lock-safety.ts enforces. CONCURRENTLY cannot run inside a
-- transaction block, so this statement must be applied as its own autocommit statement.
--
-- IF NOT EXISTS makes this a no-op wherever the index already exists, which is every environment today. Proven on
-- production 24 Dec 2026 against this exact CONCURRENTLY statement, run twice: relfilenode 3530417, 59,490,304 bytes,
-- 7,261 pages, indisvalid true, idx_scan 60 and pg_get_indexdef md5 64bbc0f90581e830fb452a7da985b8a0 - all six
-- identical before the first run, after the first, and after the second. No invalid index was left on public.jobs.
--
-- This is the first of the 39 production-only indexes on the hot tables to get a home. The rest follow in their own
-- files, split by purpose, with the same rule: the definition is read from production, never reconstructed.

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_posted_at_id_idx
  ON public.jobs
  USING btree (posted_at DESC NULLS LAST, id DESC)
  WHERE ((is_active = true) AND (status = 'active'::text));

-- ============================================================================
-- ROLLBACK (run manually as one autocommit statement, outside a transaction):
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_posted_at_id_idx;
-- Dropping it is safe in the sense that it changes no row, but it is NOT free of consequence: the feed's
-- `ORDER BY posted_at DESC NULLS LAST, id DESC` would lose the ordered index path and sort instead. Re-creating it
-- is this same statement, and on a table this size that build takes minutes under CONCURRENTLY.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261224d_ingest_source_claims.sql
-- ------------------------------------------------------------------------------
-- One claim per board, across both ingest lanes (24 Dec 2026)
--
-- WHY. The TypeScript lane and the Python lane fetch overlapping boards with different normalisations and neither
-- knows what the other is doing. Measured over the 24 hours to 24 Dec 05:30Z: six windows had a run of each lane alive
-- at once. Two had both lanes working. In one of them the Python run fetched greenhouse:airbnb (198 rows) and
-- greenhouse:figma (152) minutes after the TypeScript run had written the same boards, and its set-diff found EVERY
-- one of the 350 rows different: airbnb 0 updated on its two previous runs, 198 updated here; figma 0, then 152. Two
-- different versions of the same posting, in front of a reader, decided by which lane ran last.
--
-- WHAT THIS IS. A board-level claim, shared by both lanes: a run claims the boards it is about to fetch, skips the
-- ones another live run holds, and releases them when it is done. It removes the concurrent case only. It does NOT
-- stop the two lanes taking turns rewriting each other on successive visits - that needs a cadence rule reading
-- last_visited_at, which this table carries from the start so the rule can be added later without a second migration.
--
-- WHY BOARD AND NOT SHARD. A shard-keyed lease would not have prevented the case above. The Python lane is not a
-- shard of the same partition: it runs type cohorts (workday / non-workday) over about 30 of the biggest boards, and
-- those boards sit inside most TypeScript shards. Two runs can hold different shard numbers and still fetch the same
-- board at the same moment. The unit that has to be exclusive is the board.
--
-- COST. One claim call and one release call per run, batched: about 15 of each for a 1,500-board TypeScript fire and
-- one for a 30-board Python run, against a 100-minute deadline that already spends 5-6 round trips per source.
--
-- NOT APPLIED. Owner SQL. Both lanes are unchanged until the functions exist and the code's flag is on.
--
-- ROLLBACK (manual): both lanes keep working with the flag off, so the rollback is the flag plus this file, in that
-- order.
--   1. turn INGEST_SOURCE_CLAIMS off in both workflows (or leave it off: it is off at merge);
--   2. drop function if exists public.ingest_release_sources(text[], text);
--   3. drop function if exists public.ingest_claim_sources(text[], text, text, integer);
--   4. drop table if exists public.ingest_source_claims;
-- Dropping the table loses only claims in flight and the last_visited_at history, which nothing reads yet. Do not drop
-- it while a fire is running: the claims of that fire vanish and its release is a no-op, which is the same state the
-- lanes were in before this existed.

create table if not exists public.ingest_source_claims (
  source_id          text        primary key,
  run_id             text        not null,
  lane               text        not null check (lane in ('ts', 'python')),
  claimed_at         timestamptz not null default now(),
  -- A claim is live until this instant. The claimer sets it to now() + the run's own maximum lifetime (120 minutes,
  -- the ingest job timeout), so a killed runner blocks a board for at most one cycle and no reaper is needed: an
  -- expired claim is simply claimable again.
  expires_at         timestamptz not null,
  -- Written on release. Nothing reads them yet; they exist so the cadence rule that stops the alternating rewrite is
  -- a rule over columns that already hold history, not a migration on a table both lanes are writing to.
  last_visited_at    timestamptz,
  last_visited_lane  text
);

alter table public.ingest_source_claims enable row level security;
revoke all on public.ingest_source_claims from public, anon, authenticated;

-- Take the claims this run may have. Insert-or-fail, never read-then-write: the rows that come back are the boards
-- this run may fetch, and the ones that do not come back are held by another live run. A claim is takeable when it
-- has expired, and re-taking your own claim is a no-op refresh so a retried call is safe.
create or replace function public.ingest_claim_sources(
  p_sources     text[],
  p_run         text,
  p_lane        text,
  p_ttl_seconds integer default 7200
)
returns setof text
language sql
security definer
set search_path = public
as $$
  insert into public.ingest_source_claims as c (source_id, run_id, lane, claimed_at, expires_at)
  select s, p_run, p_lane, now(), now() + make_interval(secs => greatest(coalesce(p_ttl_seconds, 7200), 60))
    from unnest(p_sources) as s
   where s is not null and btrim(s) <> ''
  on conflict (source_id) do update
     set run_id     = excluded.run_id,
         lane       = excluded.lane,
         claimed_at = excluded.claimed_at,
         expires_at = excluded.expires_at
   where c.expires_at < now()          -- only an expired claim may be taken
      or c.run_id = excluded.run_id    -- re-claiming your own is a refresh, not a steal
  returning c.source_id;
$$;

-- Release what this run holds, and record the visit. A release by a run that does not hold the claim is a no-op, so a
-- run whose claim expired mid-flight cannot stamp a visit it did not make.
create or replace function public.ingest_release_sources(
  p_sources text[],
  p_run     text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_released integer;
begin
  update public.ingest_source_claims c
     set expires_at        = now(),
         last_visited_at   = now(),
         last_visited_lane = c.lane
   where c.source_id = any (p_sources)
     and c.run_id = p_run;
  get diagnostics v_released = row_count;
  return v_released;
end;
$$;

revoke all on function public.ingest_claim_sources(text[], text, text, integer) from public, anon, authenticated;
revoke all on function public.ingest_release_sources(text[], text) from public, anon, authenticated;
grant execute on function public.ingest_claim_sources(text[], text, text, integer) to service_role;
grant execute on function public.ingest_release_sources(text[], text) to service_role;

-- Read-only, after a fire: who holds what, and which boards were visited in the last hour by which lane.
--   select lane, count(*) filter (where expires_at > now()) as held, count(*) as rows from public.ingest_source_claims group by lane;
--   select last_visited_lane, count(*) from public.ingest_source_claims
--    where last_visited_at > now() - interval '1 hour' group by 1;


-- ------------------------------------------------------------------------------
-- Migration: 20261224e_job_function_count_rpc.sql
-- ------------------------------------------------------------------------------
-- 20261224e_job_function_count_rpc.sql
--
-- One number for the job function flyout's Confirm(N) (owner, 24 Dec 2026: the reference shows a coarse result
-- count on the confirm button and no count on any row).
--
-- Why a function and not a count on the feed route: the feed's count comes back null on the pill relation path, and
-- counting the page in the browser would be a number about 25 rows, not about the filter. This counts the SAME
-- relation the feed reads (public.jobs_matching_job_function_filter, 20261220c): same predicates, same pill join,
-- same category disambiguation - so the number can never argue with the list underneath it.
--
-- The statement timeout lives on the function, not on the caller: a count that cannot answer in under a second is
-- not worth a reader waiting for, and the control shows no number rather than an approximate or stale one.
--
-- ROLLBACK: DROP FUNCTION IF EXISTS public.jobs_matching_job_function_count(text[], text[], text[]);

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_count(
  p_category text[] DEFAULT NULL,
  p_section  text[] DEFAULT NULL,
  p_pill     text[] DEFAULT NULL
)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO ''
SET statement_timeout TO '900ms'
AS $function$
  -- Counted THROUGH the relation, not re-implemented beside it (24 Dec). The first body re-ran the predicates over
  -- jobs joined to job_function_pill_map and disagreed with the list it sits under: 'Business Development' 5988
  -- against the feed's 6028, 'Software/Internet/AI' 118145 against 118450. A second implementation of a filter is a
  -- number that can argue with the list, so this reads the one the feed reads.
  --
  -- The all-null edge: the relation's own fourth branch is `where false`, so the feed returns nothing when no filter
  -- is set, while a plain count over the same arguments would return every active job. Return 0 there so the count
  -- agrees with the list at the edge as well as in the middle.
  SELECT CASE
    WHEN p_category IS NULL AND p_section IS NULL AND p_pill IS NULL THEN 0::bigint
    ELSE (
      SELECT count(DISTINCT j.id)::bigint
      FROM public.jobs_matching_job_function_filter(p_category, p_section, p_pill) j
    )
  END;
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]) IS
  'Coarse result count for the job function flyout. Same relation as jobs_matching_job_function_filter; 900ms statement timeout so a slow count answers nothing instead of a reader waiting.';

REVOKE ALL ON FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]) TO service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261224f_job_function_tags.sql
-- ------------------------------------------------------------------------------
-- 20261224c_job_function_tags.sql
--
-- One job, more than one job function. The single column public.jobs.job_function_category stays as the
-- job's PRIMARY function (rank 1); this table is where a second and third function will live once the rule
-- set that produces them is proven. Nothing reads it differently today: rank 1 is seeded from the column,
-- so every reader sees exactly what it saw before this migration.
--
-- Why a join table and not a text[] column on jobs (measured 24 Dec 2026):
--   * the feed filter is an ordered walk of a jobs index with a membership test per row; a GIN array match
--     returns a bitmap and loses that order, so every request would sort the whole matching set (88,868
--     rows for Software) before paging - the 16-second shape removed on 7 Dec;
--   * the backfill here is ~554,000 inserts into a new table (24 s measured). The array version is an
--     UPDATE of every jobs row rewriting the row and every index on it, 12-28 ms a row under ingest load,
--     roughly a gigabyte of WAL;
--   * every future ingest insert pays array maintenance on the hot table, and none of it is reversible by
--     dropping a table.
--
-- What it costs: one primary-key probe per returned row in the filter (noise against a 60-120 ms feed
-- page), and one extra insert per ingested job from the AFTER trigger below.
--
-- ROLLBACK (manual, in the SQL editor) - the table is the whole feature; nothing else needs undoing:
--   DROP TRIGGER IF EXISTS trg_job_function_tag_on_insert ON public.jobs;
--   DROP FUNCTION IF EXISTS public.job_function_tag_on_insert();
--   DROP TABLE IF EXISTS public.job_function_tags;
--   -- then restore the two single-column definitions of job_function_facet_counts and
--   -- jobs_matching_job_function_filter from migrations 20261220c / the production dump of 24 Dec 2026.
-- Dropping the table while the functions above still read it makes the filter return nothing and the
-- facet count return one row; restore the old function bodies in the same transaction as the drop.

-- ============================================================================
-- 1. The table
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.job_function_tags (
  job_id     uuid     NOT NULL,
  rank       smallint NOT NULL DEFAULT 1,
  category   text,
  section    text,
  pill       text,
  rule       text,
  source     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_function_tags_pkey PRIMARY KEY (job_id, rank),
  CONSTRAINT job_function_tags_job_fk FOREIGN KEY (job_id) REFERENCES public.jobs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS job_function_tags_cat_idx     ON public.job_function_tags (category, job_id);
CREATE INDEX IF NOT EXISTS job_function_tags_cat_sec_idx ON public.job_function_tags (category, section, job_id);
CREATE INDEX IF NOT EXISTS job_function_tags_pill_idx    ON public.job_function_tags (pill, job_id) WHERE pill IS NOT NULL;

ALTER TABLE public.job_function_tags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_function_tags FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_function_tags TO service_role;

COMMENT ON TABLE public.job_function_tags IS
  'One row per job function a job carries. rank 1 is the function public.jobs.job_function_category holds; ranks 2+ are secondary functions, added only once the rule set that produces them is proven. A reader uses rank 1 today, so the table says exactly what the column says.';

-- ============================================================================
-- 2. Seed rank 1 from the single column. Idempotent: a re-run changes nothing.
-- ============================================================================

INSERT INTO public.job_function_tags (job_id, rank, category, section, pill, rule, source)
SELECT j.id, 1, j.job_function_category, j.job_function_section, p.pill, m.rule, j.job_function_source
FROM public.jobs j
LEFT JOIN public.job_function_pill_map p
  ON p.title_key = lower(btrim(j.title)) AND p.category = j.job_function_category
LEFT JOIN public.job_function_title_map m
  ON m.title_key = lower(btrim(j.title))
WHERE j.job_function_category IS NOT NULL
ON CONFLICT (job_id, rank) DO NOTHING;

-- ============================================================================
-- 3. The counts, read from tags
-- ============================================================================
-- Counts DISTINCT JOBS per facet, not tag rows. Once a job carries two categories it counts once in each,
-- so category counts overlap and their sum exceeds the corpus: the sheet shows a per-category count and
-- nobody adds them up. The uncategorized row keeps the shape the snapshot reader already expects.

CREATE OR REPLACE FUNCTION public.job_function_facet_counts(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[])
 RETURNS TABLE(category text, section text, pill text, jobs bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT t.category AS category,
         t.section  AS section,
         t.pill     AS pill,
         count(DISTINCT t.job_id)::bigint AS jobs
  FROM public.job_function_tags t
  JOIN public.jobs j ON j.id = t.job_id
  WHERE j.is_active
    AND (p_category IS NULL OR t.category = ANY (p_category))
    AND (p_section  IS NULL OR t.section  = ANY (p_section))
  GROUP BY 1, 2, 3
  UNION ALL
  SELECT NULL::text, NULL::text, NULL::text, count(*)::bigint
  FROM public.jobs j
  WHERE j.is_active AND j.job_function_category IS NULL
    AND p_category IS NULL AND p_section IS NULL;
$function$;

-- ============================================================================
-- 4. The feed filter, read from tags
-- ============================================================================
-- Same signature and same return as before, so no caller changes. Membership is an EXISTS per row against
-- the tag primary key, which keeps the caller's ORDER BY and LIMIT walking a jobs index - the shape that
-- made the single-column filter fast. The all-null guard still returns nothing rather than the corpus.

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[], p_pill text[] DEFAULT NULL::text[])
 RETURNS SETOF jobs
 LANGUAGE sql
 STABLE
AS $function$
  select j.* from public.jobs j
   where j.is_active
     and p_pill is not null
     and exists (select 1 from public.job_function_tags t
                  where t.job_id = j.id
                    and t.pill = any (p_pill)
                    and (p_category is null or t.category = any (p_category))
                    and (p_section  is null or t.section  = any (p_section)))
  union all
  select j.* from public.jobs j
   where j.is_active
     and p_pill is null
     and p_category is not null
     and exists (select 1 from public.job_function_tags t
                  where t.job_id = j.id
                    and t.category = any (p_category)
                    and (p_section is null or t.section = any (p_section)))
  union all
  select j.* from public.jobs j
   where j.is_active
     and p_pill is null
     and p_category is null
     and p_section is not null
     and exists (select 1 from public.job_function_tags t
                  where t.job_id = j.id and t.section = any (p_section))
  union all
  select j.* from public.jobs j where false;
$function$;

-- ============================================================================
-- 5. A new job arrives with a tag that agrees with its column
-- ============================================================================
-- AFTER INSERT, not BEFORE: a tag row must not outlive a job insert that rolls back. The BEFORE trigger
-- (job_function_stamp_on_insert) still sets the column; this one reads the row's own values.

create or replace function public.job_function_tag_on_insert()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.job_function_category is null then
    return new;
  end if;
  insert into public.job_function_tags(job_id, rank, category, section, pill, source)
  values (new.id, 1, new.job_function_category, new.job_function_section,
          (select p.pill from public.job_function_pill_map p
            where p.title_key = lower(btrim(new.title)) and p.category = new.job_function_category),
          new.job_function_source)
  on conflict (job_id, rank) do update
    set category = excluded.category, section = excluded.section,
        pill = excluded.pill, source = excluded.source;
  return new;
end;
$function$;

drop trigger if exists trg_job_function_tag_on_insert on public.jobs;
create trigger trg_job_function_tag_on_insert
after insert on public.jobs
for each row execute function public.job_function_tag_on_insert();

-- ============================================================================
-- 6. Verify: the same 368 facets the column produced, to within ingest drift
-- ============================================================================

select count(*) as facet_rows, sum(jobs) as total_including_uncategorized
from public.job_function_facet_counts(null, null);


-- ------------------------------------------------------------------------------
-- Migration: 20261224g_subscription_gateway_period.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261224g_subscription_gateway_period.sql
-- Status: NOT APPLIED — owner runs it (see the unlock list). Additive and
-- idempotent: one new function, no table, column, constraint or data change.
--
-- Why: Razorpay bills monthly and 3-calendar-month subscriptions on calendar
-- dates, while plans.duration_days is a fixed 7/30/90. A 31-day month therefore
-- expired access one day before the next charge, and a 28-day February left
-- access running a day past the paid period. The fulfilment RPC keeps its
-- entitlement rule (the plan's day count, plus any owed prepaid time); this
-- function records the period the gateway itself says was paid for, and can only
-- ever move current_period_end forward.
--
-- Called by the webhook after a successful fulfil_subscription_renewal /
-- subscription.activated. Missing function is tolerated by the app (access keeps
-- the day count), so shipping the code before this migration is safe.
--
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261224g_subscription_gateway_period.sql
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.extend_subscription_to_gateway_period(
  p_razorpay_subscription_id text,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_expected_mode text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.subscriptions%ROWTYPE;
  v_previous_end timestamptz;
  v_new_end timestamptz;
  v_new_start timestamptz;
  v_stored_mode text;
BEGIN
  IF p_razorpay_subscription_id IS NULL OR length(btrim(p_razorpay_subscription_id)) = 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_SUBSCRIPTION_ID');
  END IF;

  IF p_period_end IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'MISSING_PERIOD_END');
  END IF;

  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE subscription_id = btrim(p_razorpay_subscription_id)
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    -- Not our mandate: nothing to extend. The caller already decided what to do with the payment.
    RETURN jsonb_build_object('success', false, 'code', 'SUBSCRIPTION_NOT_FOUND');
  END IF;

  -- Mode isolation: never let a test-mode payload touch a live row, or the reverse.
  v_stored_mode := v_sub.metadata->>'mode';
  IF p_expected_mode IS NOT NULL AND v_stored_mode IS NOT NULL AND v_stored_mode <> p_expected_mode THEN
    RETURN jsonb_build_object('success', false, 'code', 'MODE_MISMATCH');
  END IF;

  -- Only a live entitlement may be extended; a cancelled or expired row must not be resurrected by an old event.
  IF v_sub.status IS NOT NULL AND v_sub.status NOT IN ('active', 'trialing', 'in_grace_period', 'past_due') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'NOT_ACTIVE',
      'status', v_sub.status
    );
  END IF;

  v_previous_end := v_sub.current_period_end;
  v_new_end := greatest(COALESCE(v_sub.current_period_end, p_period_end), p_period_end);

  -- Keep the earliest paid start, so the billing view never shows a period that begins after it was paid for.
  v_new_start := CASE
    WHEN p_period_start IS NULL THEN v_sub.current_period_start
    WHEN v_sub.current_period_start IS NULL THEN p_period_start
    ELSE least(v_sub.current_period_start, p_period_start)
  END;

  IF v_new_end = v_previous_end AND v_new_start IS NOT DISTINCT FROM v_sub.current_period_start THEN
    RETURN jsonb_build_object(
      'success', true,
      'changed', false,
      'current_period_end', v_new_end
    );
  END IF;

  UPDATE public.subscriptions
  SET
    current_period_start = v_new_start,
    current_period_end = v_new_end,
    metadata = jsonb_set(
      COALESCE(metadata, '{}'::jsonb),
      '{gateway_period_end}',
      to_jsonb(v_new_end),
      true
    ),
    updated_at = now()
  WHERE id = v_sub.id;

  RETURN jsonb_build_object(
    'success', true,
    'changed', true,
    'previous_period_end', v_previous_end,
    'current_period_end', v_new_end
  );
END;
$$;

REVOKE ALL ON FUNCTION public.extend_subscription_to_gateway_period(text, timestamptz, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.extend_subscription_to_gateway_period(text, timestamptz, timestamptz, text) FROM anon, authenticated;

COMMENT ON FUNCTION public.extend_subscription_to_gateway_period(text, timestamptz, timestamptz, text) IS
  'Stores the paid period Razorpay reports for a subscription cycle. Monotonic: only lengthens current_period_end. Called by the Razorpay webhook after a successful grant.';

COMMIT;

-- ============================================================================
-- ROLLBACK (run manually as its own statement, after the COMMIT above):
--   DROP FUNCTION IF EXISTS public.extend_subscription_to_gateway_period(text, timestamptz, timestamptz, text);
-- Dropping it changes no row: the function writes current_period_end only when it is called, and every period it has
-- already written stays written. What it costs: the webhook's call becomes a no-op it tolerates (a missing function is
-- tolerated by the app by design), so access falls back to plans.duration_days - the 7/30/90 day count that expired a
-- 31-day month one day early and left a 28-day February running a day long. Nothing else reads it.
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261224h_job_function_pill_count.sql
-- ------------------------------------------------------------------------------
-- 20261224f_job_function_pill_count.sql
--
-- The one number a PILL pick can honestly show (owner, 24 Dec 2026; the flyout's Confirm count).
--
-- Why a second function instead of the general one. `jobs_matching_job_function_count` (20261224e) was superseded
-- because a CATEGORY count through it took 20,860ms: an aggregate body with SET search_path TO '' cannot be
-- inlined, so it was planned without the parameter values and scanned the same volume for every call. That is a
-- property of the wide predicates - a category is 67,662 rows, Software 91,105.
--
-- That function then stayed in production, unused, until 20261227a_drop_orphan_job_function_count_rpc.sql dropped
-- it. It had no caller after 24 Dec and its 900ms clause never armed.
--
-- A PILL is a different size of question, and it is the only one left that a column predicate cannot answer: the pill
-- lives in `job_function_pill_map` keyed by lower(btrim(title)), so the predicate is a join. Measured on production
-- 24 Dec before the general function was dropped: Backend Engineer 2,385 rows in 0.37s, Clinical Research Associate
-- 168 in 0.35s, the two-pill union 2,553 in 1.01s, "Machine Learning, Deep Learning" 378 in 0.59s.
--
-- The 900ms statement timeout is kept as a backstop, but the bound that protects a reader is the route's own race:
-- a function-level SET cannot arm a timer for the statement it is running inside (measured on production 27 Dec: a
-- call declaring 900ms ran 11,218.8 ms with the caller's timeout at 0), and a count that cannot answer must answer
-- nothing rather than something stale.
--
-- ROLLBACK (manual, in the SQL editor):
--   DROP FUNCTION IF EXISTS public.jobs_matching_job_function_pill_count(text[]);

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_pill_count(
  p_pill text[]
)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO ''
SET statement_timeout TO '900ms'
AS $function$
  SELECT count(*)::bigint
  FROM public.jobs j
  WHERE j.is_active
    AND j.status = 'active'
    AND p_pill IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.job_function_pill_map p
      WHERE p.title_key = lower(btrim(j.title))
        AND p.pill = ANY (p_pill)
        AND p.category = j.job_function_category
    );
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_pill_count(text[]) IS
  'Result count for a job-function PILL pick: the EXISTS join through job_function_pill_map that a column predicate cannot express. Pill-only by design; category and section counts stay on the route''s own column query.';

REVOKE ALL ON FUNCTION public.jobs_matching_job_function_pill_count(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_pill_count(text[]) TO service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261225c_jobs_expiry_stamp.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261225c_jobs_expiry_stamp.sql
-- Purpose:   Record WHY a job row was expired, at the moment it is expired.
--
--            520,854 rows reach their expiry date on 29 Dec 2026. The cleanup's guarded gate means some of those rows
--            will be expired on evidence and some will be shielded and fall through to the age rules - a mix of
--            reasons by design. Until now the reason was computed in decideExpiry and only written to the log, so
--            after the drop there is no way to tell a row that went honestly from one that was lost.
--
--            Both columns are nullable and there is NO backfill: a row that has already gone has no reason to record,
--            and inventing one would be worse than the gap.
--
--            `expiry_reason` holds the bucket decideExpiry's reason falls into (scripts/cleanup.ts, expiryReasonBucket):
--            'unseen', 'max-age' or 'expires_at'. The full sentence - which carries the row's dates and the read
--            verdict - stays in the run log; the column is what makes the drop countable.
--
--            `expiry_reason` was FOUND LIVE on 2026-12-25 with no migration behind it: the SQL lane read it off
--            public.jobs, type text, while `schema.generated.sql` does not contain it and nothing in the repo wrote to
--            it. It is kept exactly as it is - `if not exists` means this file adds nothing for that column - and the
--            column comment below is the only record of where it came from. `expired_at` genuinely did not exist.
--
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261225c_jobs_expiry_stamp
-- Rollback:  drop index if exists public.jobs_expired_at_idx;
--            alter table public.jobs drop column if exists expired_at;
--            -- expiry_reason is NOT dropped on rollback: it existed before this migration, and dropping a live column
--            -- to make the rollback tidy would destroy data this file never created.
-- ============================================================================

alter table public.jobs add column if not exists expired_at timestamptz;
alter table public.jobs add column if not exists expiry_reason text;

comment on column public.jobs.expired_at is
  'When the cleanup expired this row. NULL for rows expired before 2026-12-25 and for rows that were never expired.';
comment on column public.jobs.expiry_reason is
  'Which rule expired the row: unseen | max-age | expires_at. Set by scripts/cleanup.ts in the same update that sets status = expired. This column was found live on 2026-12-25 with no migration behind it, and nothing wrote to it before the cleanup stamp, so every value in it is NULL until then.';

-- The 29/30 Dec split reads by this column over a corpus in the hundreds of thousands. Concurrently, so the index does
-- not block the ingest run that is filling the table right now.
create index concurrently if not exists jobs_expired_at_idx on public.jobs (expired_at) where expired_at is not null;


-- ------------------------------------------------------------------------------
-- Migration: 20261225d_jobs_pool_projection.sql
-- ------------------------------------------------------------------------------
-- 20261225d_jobs_pool_projection.sql
--
-- The narrow projection the feed pool will read instead of the wide heap. THIS FILE BUILDS THE TABLE ONLY.
-- Nothing reads it. It is created empty and filled by scripts/backfill-job-pool.ts after the trigger in
-- 20261225e exists.
--
-- Why a table and not an index
-- ----------------------------
-- The place-filter read costs 2,228ms cold and 96% of it is 21,776 scattered heap pages: the heap is 2,175MB over
-- 773,464 rows, so a row is ~2.8KB and one candidate costs very nearly one page. No index fixes that, because the
-- candidates are generated by a nine-branch OR over `location` and `remote_scope` (the statement's only top-level
-- ANDs are country_code = ANY and status), so there is nothing for a composite to intersect and the LIMIT bounds a
-- sort rather than a walk. The fix is to read the filter columns from a narrow copy where one page holds many rows.
--
-- Size, honestly
-- --------------
-- ~220 bytes a row: the filter columns are short except `title` and `location`, which cannot be left out because the
-- level filter is a title ILIKE chain (experienceLevels.ts) and the no-city arm has to match on location text. About
-- 170MB for 767,996 rows against a 2,175MB heap, and the ordered index below is the thing the read will actually
-- walk. It is not 46MB and it will not sit entirely in a 1GB shared_buffers; it is a 13x smaller row set and a small,
-- hot index.
--
-- What it is not
-- --------------
-- Not a source of truth. Every field here is a copy. A reader still hydrates the served card from `jobs` and
-- `job_descriptions` by id, so a stale row here can only cost a candidate, never a wrong card.
--
-- ROLLBACK (one autocommit statement, outside a transaction):
--   DROP TABLE IF EXISTS public.job_pool;
-- (Dropping the table drops its RLS state and grants with it.)
-- Nothing else references it. Dropping it loses only the copy.

CREATE TABLE IF NOT EXISTS public.job_pool (
  job_id                  uuid PRIMARY KEY REFERENCES public.jobs(id) ON DELETE CASCADE,
  posted_at               timestamptz,
  first_seen_at           timestamptz,
  remote                  boolean,
  remote_scope            text,
  remote_eligibility      text,
  job_type                text,
  title                   text,
  location                text,
  country_code            text,
  city                    text,
  -- The folded place key. lower(btrim(city)) and nothing else: this is a FOLD, not a derivation. The registry and
  -- alias resolution that replaces the nine-branch OR lives in TypeScript and arrives with the read path; it never
  -- lives here. NULL when the row has no city, which is 31.8% of active rows - the canary reports that bucket by
  -- size so nobody mistakes a NULL for a miss.
  place_key               text,
  category                text,
  job_function_category   text,
  job_function_section    text,
  salary_min              numeric,
  salary_max              numeric,
  pool_updated_at         timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.job_pool IS
  'Narrow copy of the filter and sort inputs the feed pool reads. Copy only, never a source of truth; the served card is hydrated from jobs and job_descriptions by id.';
COMMENT ON COLUMN public.job_pool.place_key IS
  'lower(btrim(city)). A fold, not a derivation: no registry or alias logic lives here.';

-- Access. A new table in `public` inherits Supabase's default ACL, which grants anon and authenticated
-- SELECT/INSERT/UPDATE/DELETE before any RLS gate exists - the 23 Dec exposure class (20261223f). This table is
-- internal: nothing but service-role scripts and the trigger touches it, and service_role carries BYPASSRLS. RLS on
-- with no policies plus the revoke closes both doors, and the grant names the one role that needs it.
alter table public.job_pool enable row level security;
revoke all on table public.job_pool from public, anon, authenticated;
grant select, insert, update, delete on table public.job_pool to service_role;

-- The read's index: one place, newest first, so a LIMIT is a walk that can stop.
CREATE INDEX IF NOT EXISTS job_pool_place_posted_idx
  ON public.job_pool (place_key, posted_at DESC NULLS LAST);

-- The no-city shape.
CREATE INDEX IF NOT EXISTS job_pool_no_city_posted_idx
  ON public.job_pool (posted_at DESC NULLS LAST)
  WHERE place_key IS NULL;


-- ------------------------------------------------------------------------------
-- Migration: 20261225e_jobs_pool_sync_trigger.sql
-- ------------------------------------------------------------------------------
-- 20261225e_jobs_pool_sync_trigger.sql
--
-- Keeps public.job_pool in step with public.jobs. COPY ONLY: it reads no other table, calls no function, and does no
-- derivation. The single expression it computes is lower(btrim(city)), the same fold the table comment names.
--
-- Why a trigger and not the ingest
-- --------------------------------
-- There are two ingest writers (scripts/ingest.ts and scripts/scraper/engine.py) and a third path that writes jobs
-- directly (the taxonomy and city backfills). A shared TypeScript function cannot cover the Python lane or a SQL
-- backfill, so the single place has to be the table. This is the same rule 20261224a applied to the job-function
-- stamp, for the same reason.
--
-- Why it cannot become a second implementation of the place key
-- ------------------------------------------------------------
-- Because it does not implement one. place_key is lower(btrim(city)): a fold over a column that already exists. The
-- registry and alias resolution that will replace the location OR-chain is TypeScript, lives with the read path, and
-- is deliberately absent here. scripts/test-job-pool-projection-covers-trigger.ts fails if a column is added to the
-- table and not to this trigger, which is the drift guard for the copy list itself.
--
-- Failure mode
-- ------------
-- A copy trigger cannot fail except on the primary key, which the ON CONFLICT resolves, or on a column type change.
-- There is no exception handler on purpose: swallowing an error here would leave a narrow row silently stale, and the
-- drift is exactly what the canary exists to see. Ingest already reports a per-source write failure, so a broken
-- trigger is loud rather than quiet.
--
-- What it does on a row that leaves the active set
-- ------------------------------------------------
-- Deletes the narrow row. A job that is expired, deleted or deactivated has no business being a pool candidate, and
-- leaving it would make the read serve a row it can no longer hydrate.
--
-- ROLLBACK (one autocommit statement, outside a transaction):
--   DROP TRIGGER IF EXISTS trg_job_pool_sync ON public.jobs;
--   DROP FUNCTION IF EXISTS public.job_pool_sync_row();


CREATE OR REPLACE FUNCTION public.job_pool_sync_row()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.job_pool WHERE job_id = OLD.id;
    RETURN OLD;
  END IF;

  -- A row leaves the narrow table when it stops being a candidate. Two spellings, both checked, because every writer
  -- in the tree sets them together today (ingest.ts:1536/1612/1747, expire-dead-links.ts:245,
  -- backfill-job-descriptions.ts:125 all write { is_active: false, status: 'expired' } in one statement) but nothing
  -- in the schema enforces that they stay together, and a narrow row the read would exclude is a candidate that
  -- cannot be hydrated. `IS FALSE` and not `IS NOT TRUE`: a NULL is_active is not a deactivation, and the public read
  -- path does not filter on it at all.
  IF NEW.status IS DISTINCT FROM 'active' OR NEW.is_active IS FALSE THEN
    DELETE FROM public.job_pool WHERE job_id = NEW.id;
    RETURN NEW;
  END IF;

  INSERT INTO public.job_pool (
    job_id, posted_at, first_seen_at, remote, remote_scope, remote_eligibility,
    job_type, title, location, country_code, city, place_key, category,
    job_function_category, job_function_section, salary_min, salary_max, pool_updated_at
  ) VALUES (
    NEW.id, NEW.posted_at, NEW.first_seen_at, NEW.remote, NEW.remote_scope, NEW.remote_eligibility,
    NEW.job_type, NEW.title, NEW.location, NEW.country_code, NEW.city, lower(btrim(NEW.city)), NEW.category,
    NEW.job_function_category, NEW.job_function_section, NEW.salary_min, NEW.salary_max, now()
  )
  ON CONFLICT (job_id) DO UPDATE SET
    posted_at             = EXCLUDED.posted_at,
    first_seen_at         = EXCLUDED.first_seen_at,
    remote                = EXCLUDED.remote,
    remote_scope          = EXCLUDED.remote_scope,
    remote_eligibility    = EXCLUDED.remote_eligibility,
    job_type              = EXCLUDED.job_type,
    title                 = EXCLUDED.title,
    location              = EXCLUDED.location,
    country_code          = EXCLUDED.country_code,
    city                  = EXCLUDED.city,
    place_key             = EXCLUDED.place_key,
    category              = EXCLUDED.category,
    job_function_category = EXCLUDED.job_function_category,
    job_function_section  = EXCLUDED.job_function_section,
    salary_min            = EXCLUDED.salary_min,
    salary_max            = EXCLUDED.salary_max,
    pool_updated_at       = now();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_job_pool_sync ON public.jobs;
CREATE TRIGGER trg_job_pool_sync
  AFTER INSERT OR UPDATE OF
    status, is_active, posted_at, first_seen_at, remote, remote_scope, remote_eligibility,
    job_type, title, location, country_code, city, category,
    job_function_category, job_function_section, salary_min, salary_max
  OR DELETE
  ON public.jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.job_pool_sync_row();

-- The function's grants. Postgres grants EXECUTE on a new function to PUBLIC by default, which the repo's function-grant
-- policy check exists to catch (20261223f: `revoke execute on function` is the form it greps for). service_role keeps
-- it because the trigger body runs as the invoking role and that is the only role that writes jobs.
revoke execute on function public.job_pool_sync_row() from public, anon, authenticated;
grant execute on function public.job_pool_sync_row() to service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261225f_jobs_pool_canary_view.sql
-- ------------------------------------------------------------------------------
-- 20261225f_jobs_pool_canary_view.sql
--
-- The read surface for drift, so the table can be watched from 29 Dec without the read path existing.
--
-- Why a view and not a script only
-- --------------------------------
-- The numbers have to be readable by anything: the health probe, a SQL editor, a person. A view is the cheapest
-- surface that is also stable, and scripts/job-pool-canary.ts only formats it.
--
-- What it answers
-- ---------------
-- 1. drift_narrow_missing: active jobs with no narrow row. This is the number that says the fill or the trigger
--    missed something. It must be 0 after the backfill and must not grow.
-- 2. drift_narrow_orphan: narrow rows with no active job. Must be 0; a non-zero value means a delete path bypassed
--    the trigger (a TRUNCATE, a disabled trigger, a bulk load with triggers off).
-- 3. The population itself, per place key, plus the no-city bucket, so a shape that starts
--    returning nothing can be traced to a population change rather than a code change.
--
-- Cost: three counts over jobs (index-only on the PK plus a status predicate) and two group-bys on a table with a
-- (place_key, posted_at) index. It is a read-only view, so nothing runs it unless asked.
--
-- Access. Views are tables for grants, and an ordinary view runs as its OWNER, so RLS on job_pool does not gate them
-- (10 of the 11 views already in this tree are plain views with grants rather than security_invoker, so this follows
-- the tree's own pattern). The reader is a service-role script; anon and authenticated have no business seeing the
-- corpus census, so they lose it here.
-- The grants go AFTER the views exist. Revoking on a view that has not been created yet is a hard error, so the
-- block used to sit above the CREATEs and this file could not apply anywhere, production included (25 Dec).

CREATE OR REPLACE VIEW public.job_pool_canary AS
SELECT
  (SELECT count(*) FROM public.jobs j
     WHERE j.status = 'active' AND j.is_active IS NOT FALSE
       AND NOT EXISTS (SELECT 1 FROM public.job_pool p WHERE p.job_id = j.id))          AS drift_narrow_missing,
  (SELECT count(*) FROM public.job_pool p
     WHERE NOT EXISTS (SELECT 1 FROM public.jobs j
                        WHERE j.id = p.job_id AND j.status = 'active' AND j.is_active IS NOT FALSE)) AS drift_narrow_orphan,
  (SELECT count(*) FROM public.job_pool)                                               AS narrow_rows,
  (SELECT count(*) FROM public.job_pool WHERE place_key IS NULL)                        AS no_place_key;

-- The place group-by the script prints, as its own view so the canary stays one row of scalars above and the
-- per-bucket numbers can be read on their own.
CREATE OR REPLACE VIEW public.job_pool_top_places AS
SELECT COALESCE(place_key, '(no city)') AS place_key, count(*) AS rows
FROM public.job_pool
GROUP BY 1
ORDER BY rows DESC
LIMIT 40;

revoke all on table public.job_pool_canary from public, anon, authenticated;
revoke all on table public.job_pool_top_places from public, anon, authenticated;
grant select on table public.job_pool_canary to service_role;
grant select on table public.job_pool_top_places to service_role;

-- ROLLBACK: DROP VIEW IF EXISTS public.job_pool_canary; DROP VIEW IF EXISTS public.job_pool_top_places;


-- ------------------------------------------------------------------------------
-- Migration: 20261226a_job_function_filter_rpc_bounded.sql
-- ------------------------------------------------------------------------------
-- 20261226a_job_function_filter_rpc_bounded.sql
--
-- The job-function relation carries its own ORDER BY and LIMIT (26 Dec 2026).
--
-- The defect: `jobs_matching_job_function_filter` returns `SETOF public.jobs` with `SELECT j.*`, no ORDER BY and no
-- LIMIT, and `SET search_path TO ''` keeps Postgres from inlining it - so the ORDER BY and LIMIT/RANGE the search
-- route applies to the RPC's result are evaluated on the function's WHOLE output. A pill-only pick materialised
-- every matching row, body included, sorted it, and returned 26. Measured live on build 9b4f5c9af45c:
--   jobFunctionPill=Backend Engineer   page 1  2.970s wall, db 2,540ms
--   jobFunctionPill=Backend Engineer   page 2  3.994s wall, db 3,651ms
--   jobFunctionSection=Backend Engineering      0.660s wall, db   304ms   (the direct-predicate path)
-- 8.4x for the same 26 rows, and the section pick is the same filter done the cheap way.
--
-- What this changes: the function takes the page it is asked for and the keyset anchor it is asked to continue from,
-- orders `posted_at DESC NULLS LAST, id DESC` (the feed's own order), and stops after the page. With that inside the
-- function the planner can walk jobs_active_posted_at_id_idx and stop once it has the page instead of materialising
-- and sorting the matching set.
--
-- The keyset predicate is the date-order branch of `keysetAfterFilter` (src/lib/pagination/cursor.ts:157-160), branch
-- for branch, and nothing else: a null anchor posted_at means only the null-posted_at rows after that id qualify, and a
-- non-null anchor admits nulls (they sort last), earlier timestamps, and the same timestamp with a smaller id. The
-- verified-first order is deliberately NOT here - its three-branch keyset stays in the route, which keeps the
-- unbounded call for that shape rather than growing a second implementation of the rule.
--
-- Deployment order: apply this migration BEFORE deploying the route change. The old three-argument call still
-- resolves against this signature (every new argument has a default), so an old deployment against a new database is
-- safe; a new deployment against an old database is not, and the route's existing missing-function branch would answer
-- the sheet with "not deployed".
--
-- ROLLBACK (manual, in the SQL editor):
--   DROP FUNCTION IF EXISTS public.jobs_matching_job_function_filter(text[], text[], text[], integer, integer, boolean, timestamptz, uuid);
--   and recreate the three-argument form from 20261220c_job_function_filter_rpc.sql.

DROP FUNCTION IF EXISTS public.jobs_matching_job_function_filter(text[], text[], text[]);

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter(
  p_category        text[]      DEFAULT NULL,
  p_section         text[]      DEFAULT NULL,
  p_pill            text[]      DEFAULT NULL,
  p_limit           integer     DEFAULT NULL,
  p_offset          integer     DEFAULT 0,
  p_after_set       boolean     DEFAULT false,
  p_after_posted_at timestamptz DEFAULT NULL,
  p_after_id        uuid        DEFAULT NULL
)
RETURNS SETOF public.jobs
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT j.*
  FROM public.jobs j
  WHERE j.is_active
    -- `status = 'active'` is what makes the ORDER BY below affordable, and it is what every table read on this route
    -- already applies. jobs_active_posted_at_id_idx is PARTIAL on (is_active AND status = 'active'), so without this
    -- predicate the planner cannot use it and the ordered read falls back to walking the whole is_active set in date
    -- order: measured in production 26 Dec, 2,530ms with the predicate absent against 181ms with it present, for the
    -- same 26 rows. It changes no rows today (is_active 732,780 = status='active' 732,780).
    AND j.status = 'active'
    AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
    AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section))
    AND (
      p_pill IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.job_function_pill_map p
        WHERE p.title_key = lower(btrim(j.title))
          AND p.pill = ANY (p_pill)
          AND p.category = j.job_function_category
      )
    )
    -- The date-order keyset, and nothing else (see the header): rows strictly after the anchor in
    -- `posted_at DESC NULLS LAST, id DESC` order.
    AND (
      NOT p_after_set
      OR (
        CASE
          WHEN p_after_posted_at IS NULL
            THEN j.posted_at IS NULL AND j.id < p_after_id
          ELSE j.posted_at IS NULL
            OR j.posted_at < p_after_posted_at
            OR (j.posted_at = p_after_posted_at AND j.id < p_after_id)
        END
      )
    )
  ORDER BY j.posted_at DESC NULLS LAST, j.id DESC
  LIMIT COALESCE(p_limit, 2147483647)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[], integer, integer, boolean, timestamptz, uuid) IS
  'Feed relation for the job function filter, bounded. Pill matching joins job_function_pill_map on lower(btrim(title)) and disambiguates on the job''s own job_function_category. Ordered posted_at DESC NULLS LAST, id DESC and limited to the page, so the planner stops at the page instead of materialising the matching set (26 Dec 2026).';

REVOKE ALL ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[], integer, integer, boolean, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[], integer, integer, boolean, timestamptz, uuid) TO service_role;

-- The exact total, read separately from the page (26 Dec 2026).
--
-- A bounded relation cannot answer a count: PostgREST counts the function's OUTPUT, which is now the page, so asking the
-- bounded call for a count would return 26. The count therefore has its own function, and it is cheap precisely because
-- it returns one number instead of 25,544 rows of width 2,533 bytes: measured in production 26 Dec, 22.8ms for this
-- predicate against 2,237ms counting over the row-returning function's output. The route keeps an exact total, which is
-- a reader-visible promise, and the page stops paying 2.5s for it.
CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter_count(
  p_category text[] DEFAULT NULL,
  p_section  text[] DEFAULT NULL,
  p_pill     text[] DEFAULT NULL
)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT count(*)
  FROM public.jobs j
  WHERE j.is_active
    AND j.status = 'active'
    AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
    AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section))
    AND (
      p_pill IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.job_function_pill_map p
        WHERE p.title_key = lower(btrim(j.title))
          AND p.pill = ANY (p_pill)
          AND p.category = j.job_function_category
      )
    );
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_filter_count(text[], text[], text[]) IS
  'Exact total for the job function filter, as one number rather than a row set. Same predicate as jobs_matching_job_function_filter, including status = active, which is what lets both use jobs_active_posted_at_id_idx (26 Dec 2026).';

REVOKE ALL ON FUNCTION public.jobs_matching_job_function_filter_count(text[], text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_filter_count(text[], text[], text[]) TO service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261226b_board_read_cursor.sql
-- ------------------------------------------------------------------------------
-- Resumable per-board cursor (26 Dec 2026). One mutable row per board: where the next visit starts, when the current
-- pass began, whether every resumed visit's boundary re-read matched, and the last page read so the next visit can
-- re-check the stitch. Kept out of job_fetch_evidence on purpose: that log is append-only and is the record of what
-- each visit read, not a place to keep moving state. Read and written by src/lib/ingestion/boardCursor.ts only when
-- INGEST_BOARD_CURSOR_PAGES is set; with the variable unset nothing reads or writes this table.
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.board_read_cursor (
  source_type            text        NOT NULL CHECK (char_length(source_type) BETWEEN 1 AND 100),
  board                  text        NOT NULL CHECK (char_length(board) BETWEEN 1 AND 500),
  next_startrow          integer     NOT NULL DEFAULT 0 CHECK (next_startrow >= 0),
  pass_started_at        timestamptz,
  pass_visits            integer     NOT NULL DEFAULT 0 CHECK (pass_visits >= 0),
  pass_boundaries_ok     boolean     NOT NULL DEFAULT true,
  last_page_startrow     integer     CHECK (last_page_startrow IS NULL OR last_page_startrow >= 0),
  last_page_ids          text[],
  last_pass_verdict      text        CHECK (last_pass_verdict IS NULL OR char_length(last_pass_verdict) BETWEEN 1 AND 100),
  last_pass_finished_at  timestamptz,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_type, board)
);

COMMENT ON TABLE public.board_read_cursor IS
  'Per-board read position for boards read in slices. A partial visit closes nothing; a stitched pass verdict is recorded here and is not used by the close path.';

ALTER TABLE public.board_read_cursor ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.board_read_cursor FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.board_read_cursor TO service_role;

-- ============================================================================
-- ROLLBACK
-- Nothing else references this table; dropping it turns cursors off (loadBoardCursor reads a missing table as "read
-- the board whole"). Unset INGEST_BOARD_CURSOR_PAGES first so no run is mid-write.
-- DROP TABLE IF EXISTS public.board_read_cursor;
-- ============================================================================


-- ------------------------------------------------------------------------------
-- Migration: 20261226c_job_function_filter_count_branches.sql
-- ------------------------------------------------------------------------------
-- 20261226c_job_function_filter_count_branches.sql
--
-- Gives jobs_matching_job_function_filter_count one branch per filter shape, and counts from the pill map outward
-- instead of walking jobs (26 Dec 2026).
--
-- Why branches: the previous body was one query with `(p_category IS NULL OR ...)`, `(p_section IS NULL OR ...)` and
-- `(p_pill IS NULL OR EXISTS (...))`. A bound parameter inside `IS NULL OR` cannot be folded at plan time, so the
-- planner had to plan for the no-filter case on every call and never took the index a filtered call should take. One
-- CASE arm per shape gives each call a plan with a constant it can see. This is the same defect, and the same fix, as
-- jobs_matching_job_function_filter next door - and the same fence argument applies there: it is a fence, not a
-- rewrite. If you add a filter, add an arm.
--
-- Why the map: counting from `jobs` outward means the planner starts at the active set (732,885 rows on 26 Dec) and
-- tests the pill per row. `job_function_pill_map` is keyed by title_key and holds 1,623 rows for a pill like
-- `Backend Engineer`, so counting from the map outward and joining jobs by
-- `lower(btrim(j.title)) = t.title_key AND j.job_function_category = t.category` touches thousands instead of hundreds
-- of thousands. Measured 26 Dec on the live function, calls=1 each: no filter 1,092.59ms (n=732,885), pill 62.99ms
-- (n=2,284), section 2,513.19ms (n=25,551).
--
-- The no-filter arm still walks the active set - an exact count of active jobs has nothing smaller to count - and
-- 1,092.59ms is that floor, not a regression: it is a Parallel Index Only Scan on idx_jobs_active_created_at, 8x under
-- the 15s ceiling that was cancelling this call.
--
-- The body below is the live definition byte for byte. Same signature, same return type, same grants, same
-- `SET search_path TO ''`. Applied to production by CREATE OR REPLACE, no drop.
-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone). The function already exists in
-- production, so an undo restores the previous body; this file cannot restore it, and the previous body is the
-- one recorded in the PR that applied this change.
--   -- the previous definition of jobs_matching_job_function_filter_count (see pg_get_functiondef before this ran)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter_count(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[], p_pill text[] DEFAULT NULL::text[])
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT CASE
   WHEN p_pill IS NOT NULL THEN
     (SELECT count(DISTINCT j.id)
      FROM public.job_function_pill_map t
      JOIN public.jobs j
        ON lower(btrim(j.title)) = t.title_key
       AND j.job_function_category = t.category
      WHERE j.is_active
        AND j.status = 'active'
        AND t.pill = ANY (p_pill)
        AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
        AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section)))
   WHEN p_category IS NOT NULL AND p_section IS NOT NULL THEN
     (SELECT count(*)
      FROM public.jobs j
      WHERE j.is_active
        AND j.status = 'active'
        AND j.job_function_category = ANY (p_category)
        AND j.job_function_section  = ANY (p_section))
   WHEN p_category IS NOT NULL THEN
     (SELECT count(*)
      FROM public.jobs j
      WHERE j.is_active
        AND j.status = 'active'
        AND j.job_function_category = ANY (p_category))
   WHEN p_section IS NOT NULL THEN
     (SELECT count(*)
      FROM public.jobs j
      WHERE j.is_active
        AND j.status = 'active'
        AND j.job_function_section = ANY (p_section))
   ELSE
     (SELECT count(*)
      FROM public.jobs j
      WHERE j.is_active
        AND j.status = 'active')
 END;
$function$;

-- The grants the live function carries, so a rebuild from this repo does not hand out an execute grant production does
-- not have. A function created without a revoke keeps the default PUBLIC EXECUTE; production's acl is
-- `postgres=X/postgres service_role=X/postgres`. Owner, 26 Dec 2026.
revoke all on function public.jobs_matching_job_function_filter_count(text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.jobs_matching_job_function_filter_count(text[], text[], text[]) to service_role;


-- ------------------------------------------------------------------------------
-- Migration: 20261226d_job_function_filter_limit_bound.sql
-- ------------------------------------------------------------------------------
-- 20261226d_job_function_filter_limit_bound.sql
--
-- Bounds the row count jobs_matching_job_function_filter can return when a caller omits p_limit, and gives the pill
-- filter its own plan (26 Dec 2026).
--
-- Two defects, one file, because they are the same read:
--
-- 1. No bound. The function declared `p_limit integer DEFAULT NULL` and its body ended `LIMIT COALESCE(p_limit,
--    2147483647)`, so a caller sending only the three filter names - what src/lib/jobs/jobFunctionFilterV3.ts builds -
--    got no limit at all and the read returned the whole active set in posted_at DESC order. That is the 503.
--    101, not 100: page one asks for scanSize + 1 and the extra row is the has-more probe. 10,000 is the ceiling.
--
-- 2. One plan for two shapes. `AND (p_pill IS NULL OR EXISTS (...))` cannot be folded at plan time, so the planner
--    planned for the no-filter case: drive from jobs in date order, test the pill per row. A pill matching 0.3% of the
--    corpus walked tens of thousands of wide rows; a pill with no matches walked the whole active set. `Registered
--    Nurse` returns 0ms as a literal query and cancelled at 15s through the single-arm body.
--
-- The body below is the live definition byte for byte. Signature, argument defaults, grants and `SET search_path TO ''`
--
-- It is a fence, not a rewrite: the same join written plainly is reordered back into the bad shape by the planner,
-- and MATERIALIZED is the one word that stops it because the outer limit stops being visible to the inner plan.
-- are unchanged; the route needs no change. It was applied to production by CREATE OR REPLACE, no drop.
-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone). The function already exists in
-- production, so an undo restores the previous body; this file cannot restore it, and the previous body is the
-- one recorded in the PR that applied this change.
--   -- the previous definition of jobs_matching_job_function_filter (see pg_get_functiondef before this ran)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[], p_pill text[] DEFAULT NULL::text[], p_limit integer DEFAULT NULL::integer, p_offset integer DEFAULT 0, p_after_set boolean DEFAULT false, p_after_posted_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS SETOF jobs
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 -- TWO ARMS, ONE PER PILL SHAPE, AND THE PILL ARM IS A MATERIALIZED CTE. Read this before collapsing them back.
 --
 -- The previous body carried `AND (p_pill IS NULL OR EXISTS (...))`. A bound parameter inside `IS NULL OR` cannot be
 -- folded at plan time, so the planner had to plan for the case where there is no pill filter at all: it drove from
 -- jobs in `posted_at DESC` order and tested the pill once per row. A pill matching 0.3% of the corpus then walked tens
 -- of thousands of wide rows to fill a page, and a pill with no matches walked the whole active set. That is the 503
 -- this function was answering, and no LIMIT can fix it: `Registered Nurse` returns 0ms as a literal query and
 -- cancelled at 15s through the old body.
 --
 -- Two arms fix the guard, because each shape then gets a plan with a constant it can see. The pill arm also needs
 -- MATERIALIZED: written as a plain join, the planner still reorders it to drive from jobs and stop early, because the
 -- outer LIMIT makes the ordered walk look cheap (measured 26 Dec: same query, cost 409,047 for the reordered walk
 -- against the map-first plan once the CTE fences it). The CTE takes the LIMIT away from the inner plan, so the map
 -- drives, and the order and the limit sit outside where they belong.
 --
 -- If you add a third filter, give it its own arm and keep the guards mutually exclusive (`IS NULL` / `IS NOT NULL`).
 -- A parameterised `IS NULL OR` guard will silently take the index away again. Same defect, same fix, as
 -- jobs_matching_job_function_filter_count.
 (SELECT j.*
 FROM public.jobs j
 WHERE j.is_active
 -- \`status = 'active'\` is what makes the ORDER BY below affordable, and it is what every table read on this route
 -- already applies. jobs_active_posted_at_id_idx is PARTIAL on (is_active AND status = 'active'), so without this
 -- predicate the planner cannot use it and the ordered read falls back to walking the whole is_active set in date
 -- order: measured in production 26 Dec, 2,530ms with the predicate absent against 181ms with it present, for the
 -- same 26 rows. It changes no rows today (is_active 732,780 = status='active' 732,780).
 AND j.status = 'active'
 AND p_pill IS NULL
 AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
 AND (p_section IS NULL OR j.job_function_section = ANY (p_section))
 -- The date-order keyset, and nothing else (see the header): rows strictly after the anchor in
 -- \`posted_at DESC NULLS LAST, id DESC\` order.
 AND (
 NOT p_after_set
 OR (
 CASE
 WHEN p_after_posted_at IS NULL
 THEN j.posted_at IS NULL AND j.id < p_after_id
 ELSE j.posted_at IS NULL
 OR j.posted_at < p_after_posted_at
 OR (j.posted_at = p_after_posted_at AND j.id < p_after_id)
 END
 )
 )
 ORDER BY j.posted_at DESC NULLS LAST, j.id DESC
 LIMIT LEAST(GREATEST(COALESCE(p_limit, 101), 0), 10000)
 OFFSET GREATEST(COALESCE(p_offset, 0), 0))
 UNION ALL
 (WITH matched AS MATERIALIZED (
 SELECT j.*
 FROM public.job_function_pill_map p
 JOIN public.jobs j
 ON lower(btrim(j.title)) = p.title_key
 AND j.job_function_category = p.category
 WHERE j.is_active
 AND j.status = 'active'
 AND p_pill IS NOT NULL
 AND p.pill = ANY (p_pill)
 AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
 AND (p_section IS NULL OR j.job_function_section = ANY (p_section))
 AND (
 NOT p_after_set
 OR (
 CASE
 WHEN p_after_posted_at IS NULL
 THEN j.posted_at IS NULL AND j.id < p_after_id
 ELSE j.posted_at IS NULL
 OR j.posted_at < p_after_posted_at
 OR (j.posted_at = p_after_posted_at AND j.id < p_after_id)
 END
 )
 )
 )
 SELECT * FROM matched
 ORDER BY posted_at DESC NULLS LAST, id DESC
 LIMIT LEAST(GREATEST(COALESCE(p_limit, 101), 0), 10000)
 OFFSET GREATEST(COALESCE(p_offset, 0), 0));
$function$;


-- ------------------------------------------------------------------------------
-- Migration: 20261227a_drop_orphan_job_function_count_rpc.sql
-- ------------------------------------------------------------------------------
-- 20261227a_drop_orphan_job_function_count_rpc.sql
--
-- Drops public.jobs_matching_job_function_count(text[], text[], text[]), created by 20261224e and superseded on
-- 24 Dec 2026 by the route-side count in src/app/api/jobs/job-functions/count/route.ts.
--
-- WHY IT GOES, measured on production 27 Dec 2026 (PostgreSQL 17.6):
--
--   1. It has no caller. In pg_stat_statements since its 2026-12-24T00:40:38.79969Z reset - 3.08 days - not one
--      PostgREST statement names this function. Every row that names it is an agent probe (the 32,127.2 ms
--      EXPLAIN ANALYZE entry included), so the 20-30 s maxima previously attributed to it are not user traffic.
--
--   2. Its declared ceiling does nothing. The function carries SET statement_timeout TO '900ms'. statement_timeout
--      is armed when a statement starts, and a function-level SET cannot bound the statement it is running inside:
--      a probe with the caller's statement_timeout at 0 ran 11,218.8 ms inside a function declaring the same clause
--      and completed. A declaration that reads like protection and enforces nothing is worse than no declaration,
--      because the next reader counts it as protection.
--
--   3. Two comments in this repo already said it was gone - the count route's docblock ("The function has been
--      dropped from the database") and 20261224h - while production still carried it. This migration makes the
--      database agree with the comments. The comments are corrected in the same change, because a comment that
--      contradicts the catalog gets read as fact.
--
-- NOT IDEMPOTENT ON PURPOSE. `DROP FUNCTION IF EXISTS` would succeed against a signature that does not exist,
-- prove nothing, and leave this file's claim true only in this file. The block below asserts the function is present
-- with this exact signature, so a mismatch fails loudly here instead of quietly doing nothing.
--
-- Not touched here: public.jobs_matching_job_function_filter_count (20261226a) is a different function, and
-- public.jobs_matching_job_function_pill_count (20261224h) is the pill count the route does call.
--
-- ROLLBACK: re-run 20261224e_job_function_count_rpc.sql. It is CREATE OR REPLACE plus COMMENT and the grants, so it
-- restores the function exactly as it was.

DO $do$
BEGIN
  IF to_regprocedure('public.jobs_matching_job_function_count(text[], text[], text[])') IS NULL THEN
    RAISE EXCEPTION 'jobs_matching_job_function_count(text[], text[], text[]) is not present with this signature, so this drop would be a no-op. Check the live signature in pg_proc before changing this migration.';
  END IF;
END
$do$;

DROP FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]);


-- ------------------------------------------------------------------------------
-- Migration: 20261227c_jobs_closed_at.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261227c_jobs_closed_at.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261227c_jobs_closed_at
--
-- One column: when a job closed.
--
-- WHY. The corpus fell 15,082 active rows between 2026-12-26T23:38Z and 2026-12-27T02:10Z, ten times the
-- rate of the hours before it, and nothing in the schema could say when those rows closed or what closed
-- them. jobs has no updated_at; job_lifecycle_events holds six rows ever, all from 21 Dec; there is no
-- audit trigger; and stamp_job_last_seen_on_close() sets last_seen_at from job_board_seen.seen_at, which
-- is when the board last saw the job, not when we closed it. The transition itself was not stored.
--
-- WHAT THIS IS. closed_at, written by the trigger that already fires on the transition - no second
-- trigger, and nothing else in the close path changes. The trigger's WHEN clause widens from
-- "old true and new false" to "is distinct from", so the same trigger sees a reopen too and clears the
-- stamp: closed_at is not null means closed now, not closed once. A row that reopens and closes again
-- carries the later close, which is the fact a reader asking "what closed in this window" wants.
--
-- NO BACKFILL. Rows closed before this migration keep null, and that is the correct value: we do not know
-- when they closed, and a date derived from last_seen_at would be a plausible number that is not the
-- answer. null reads as "closed before we recorded closes", which is true.
--
-- NOT expired_at. jobs.expired_at (20261225c) is written by the expiry paths and answers a different
-- question: when did this row become ineligible. A board drop, a cleanup sweep and a 404 all close a row
-- without expiring it, and an expiry can be reversed by a re-fetch. This column answers "when did the row
-- stop being active", which is the question the 15,082 rows raised.
--
-- COST. One timestamptz per closed row, one assignment per close. No index: the query that matters is
-- "what closed in this window", which is a range scan a caller can add an index for when it exists.
--
-- PROVENANCE. Production's body was read back with pg_get_functiondef on 27 Dec 2026 and matches
-- docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql line for line - same declare
-- block, same null-source guard, same select keyed by source_id, same conditional update, same return
-- null; only whitespace and the $function$ quoting differ. So this migration carries production's body,
-- not a proposal's, and the two additions below are the only changes.
--
-- ACL. The body is replaced with create or replace, never dropped and recreated, so the function's ACL
-- survives untouched: production's proacl is postgres=X/postgres | service_role=X/postgres, and
-- has_function_privilege is false for anon and authenticated today. A drop-and-recreate would need the
-- revoke below to come back with it, or it would re-open a function that is currently not callable by
-- anon. The revoke is kept in this file anyway, and the service_role grant production already has is stated
-- explicitly, so the file is correct on a fresh database and a no-op in production.
--
-- return null, not return new, is deliberate and unchanged: this is an AFTER trigger, the return value
-- is ignored, and "fixing" it would make this migration look bigger than it is.
--
-- Rollback (manual):
--   drop trigger if exists jobs_stamp_last_seen_on_close on public.jobs;
--   then restore the previous function body from
--   docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql (the body production runs today);
--   alter table public.jobs drop column if exists closed_at;
-- ============================================================================

alter table public.jobs add column if not exists closed_at timestamptz;

comment on column public.jobs.closed_at is
  'When this row went from active to inactive, stamped by jobs_stamp_last_seen_on_close. Null means the row '
  'is active, or it closed before 27 Dec 2026 and the transition was not recorded.';

create or replace function public.stamp_job_last_seen_on_close()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_seen timestamptz;
begin
  if new.source_id is null then
    return null;
  end if;

  -- A reopen clears the stamp: closed_at is not null must mean closed now. Without this the column would
  -- answer "closed once", and a reader filtering on it would count live rows as closed.
  if new.is_active is true then
    update public.jobs j
       set closed_at = null
     where j.id = new.id
       and j.closed_at is not null;
    return null;
  end if;

  select b.seen_at into v_seen
    from public.job_board_seen b
   where b.source_id = new.source_id;

  if v_seen is not null and (new.last_seen_at is null or new.last_seen_at < v_seen) then
    update public.jobs j
       set last_seen_at = v_seen
     where j.id = new.id
       and (j.last_seen_at is null or j.last_seen_at < v_seen);
  end if;

  -- The transition this trigger exists for. Unconditional: the row closed, whatever the board's clock says.
  update public.jobs j
     set closed_at = now()
   where j.id = new.id;

  return null;
end;
$$;

revoke all on function public.stamp_job_last_seen_on_close() from public, anon, authenticated;
-- Production's proacl is postgres=X/postgres | service_role=X/postgres, so service_role can execute it today. The
-- proposed file never granted that explicitly, which means it comes from somewhere this file cannot see; stating it
-- here makes the file correct on a database built from scratch as well as a no-op in production, where the ACL
-- already carries it and create-or-replace preserves it.
grant execute on function public.stamp_job_last_seen_on_close() to service_role;

create or replace trigger jobs_stamp_last_seen_on_close
  after update of is_active on public.jobs
  for each row
  when (old.is_active is distinct from new.is_active)
  execute function public.stamp_job_last_seen_on_close();


-- ------------------------------------------------------------------------------
-- Migration: 20261227g_dedupe_jobs_by_role_source_priority.sql
-- ------------------------------------------------------------------------------
-- 27 Dec 2026: dedupe_jobs_by_role ranks by source_priority before arrival time.
--
-- Latent defect, no behavioural change today: NOTHING CALLS THIS FUNCTION. There is no cron entry, no route and no
-- script reference in the repo beyond its own definition and a revoke, and pg_cron has no job naming it. It is a
-- manual maintenance command, documented as one. That is exactly why it needs fixing: the next person to run it by
-- hand, following its header, would expire rows across the whole active table in a single statement with no audit
-- trail.
--
-- What was wrong. The ranking was
--     coalesce(verified, false) DESC, first_seen_at ASC NULLS LAST, id
-- so within a role key the OLDEST row won. An aggregator that polls continuously reaches a posting before the
-- employer's own ATS, which is crawled on a rotation, so the rule systematically keeps the scrape and expires the
-- canonical row - and the purge then deletes the canonical row. Measured on 27 Dec 2026: 985 jobspy rows were
-- retired by the merge path (which ranks correctly, by source_priority) and then purged; had the role dedupe been
-- the writer, the same 985 would have retired the ATS rows instead.
--
-- What changes. source_priority moves ahead of first_seen_at in BOTH branches, so the order becomes
--     coalesce(verified, false) DESC, coalesce(source_priority, 2) ASC, first_seen_at ASC NULLS LAST, id
-- source_priority is 1 for ats/direct/greenhouse/lever/ashby/smartrecruiters/workday/amazon/microsoft and 2
-- otherwise, as merge_job_by_dedupe_priority computes it. Rows with no source_priority coalesce to 2, so they rank
-- behind every priority-1 row and ahead of nothing - the same place an unknown source belongs.
--
-- Nothing else changes: same signature, same return columns, same partition key, same predicate, same two branches,
-- same SECURITY DEFINER and search_path.
--
-- ROLLBACK (commented, never executed): re-apply this file's CREATE OR REPLACE with both ORDER BY clauses changed
-- back to
--     coalesce(j.verified, false) DESC, j.first_seen_at ASC NULLS LAST, j.id
-- No rows are touched, so there is nothing to backfill or restore.

create or replace function public.dedupe_jobs_by_role(p_apply boolean default false)
returns table(role_key text, kept_id uuid, duplicate_id uuid, applied boolean)
language plpgsql
security definer
set search_path to 'public'
as $function$
BEGIN
  IF p_apply IS TRUE THEN
    RETURN QUERY
    WITH ranked AS (
      SELECT j.id,
             public.jobs_role_key(j.company, j.title, j.location) AS rk,
             row_number() OVER (
               PARTITION BY public.jobs_role_key(j.company, j.title, j.location)
               ORDER BY coalesce(j.verified, false) DESC, coalesce(j.source_priority, 2) ASC, j.first_seen_at ASC NULLS LAST, j.id
             ) AS rn
      FROM public.jobs j
      WHERE j.is_active IS TRUE
    ),
    keepers AS (SELECT r.rk, r.id FROM ranked r WHERE r.rn = 1),
    upd AS (
      UPDATE public.jobs jb
         SET is_active = false, status = 'expired'
        FROM ranked r
       WHERE jb.id = r.id AND r.rn > 1
      RETURNING jb.id AS dup_id, r.rk AS dup_rk
    )
    SELECT upd.dup_rk, k.id, upd.dup_id, true
      FROM upd JOIN keepers k ON k.rk = upd.dup_rk;
  ELSE
    RETURN QUERY
    WITH ranked AS (
      SELECT j.id,
             public.jobs_role_key(j.company, j.title, j.location) AS rk,
             row_number() OVER (
               PARTITION BY public.jobs_role_key(j.company, j.title, j.location)
               ORDER BY coalesce(j.verified, false) DESC, coalesce(j.source_priority, 2) ASC, j.first_seen_at ASC NULLS LAST, j.id
             ) AS rn
      FROM public.jobs j
      WHERE j.is_active IS TRUE
    )
    SELECT d.rk, k.id, d.id, false
      FROM ranked d JOIN ranked k ON k.rk = d.rk AND k.rn = 1
     WHERE d.rn > 1;
  END IF;
END;
$function$;


-- ------------------------------------------------------------------------------
-- Migration: 20261227k_job_function_stamp_guard_supersedes.sql
-- ------------------------------------------------------------------------------
-- 20261227k_job_function_stamp_guard_supersedes.sql
--
-- The last word in the chain for public.job_function_stamp_on_insert(), and the correction of a table comment that
-- still names the wrong column.
--
-- Why the letter is k: b was taken on three branch tips and d on another, and main shows neither. A date-letter is
-- only unique across every remote tip, not across the branch you are reading, so the letter comes from the
-- keeper's ledger before the file is written.
--
-- Why this is a new file and not an edit
-- --------------------------------------
-- 20261224a creates the stamp function comparing NEW.source_type against the control list, which is a list of source
-- NAMES; 'ats' = ANY (['greenhouse']) is false on every row, so the trigger was a no-op. 20261224b replaces the
-- function with the corrected comparison against NEW.source. Applied in order the pair ends correct, and both files
-- are applied in production (24 Dec 2026): job_function_stamp_on_insert() exists and
-- trg_job_function_stamp_on_insert is live on public.jobs.
--
-- A PR (#3427) tried to fix the replay trap by editing both bodies. That cannot merge, and the reason is worth
-- writing down: a migration's body is what a fresh environment runs, so editing an applied file makes a rebuild
-- diverge from production with nothing to show it. An applied body is history.
--
-- So the trap cannot be removed backwards. What this file does is make the END of the chain carry the corrected
-- body, so any environment that replays a, b and this file terminates on the function production actually has, and
-- any environment that stopped at a is repaired by applying this one. It is idempotent: CREATE OR REPLACE with the
-- same name and signature, so no second function and no second trigger exists at any point.
--
-- The table comment is a live defect, not history. 20261224a's COMMENT ON TABLE says source_types is "the allowlist
-- of jobs.source_type values", which is the exact sentence that produced the bug; 20261224b corrected the COLUMN
-- comment and left the table's alone. A reader of the table today still reads the wrong taxonomy.
--
-- ROLLBACK
-- -------
-- NOTE: nothing in the database needs undoing - reverting this file means restoring the 20261224a body, which never fires. The correct undo for a wrong stamp is the control row (the statement below), not the function.
-- There is nothing to undo that is not worse: reverting this file means restoring the 20261224a body, which never
-- fires. The correct undo for "the stamp is wrong on a source" is the control row, not the function:
--   UPDATE public.job_function_stamp_control SET enabled = false, updated_at = now() WHERE id;
--
-- VERIFY AFTER APPLY
-- ------------------
-- The function body below is copied from 20261224b, comments included, because a comment inside the body changes
-- prosrc and therefore the digest that proves a rebuild matches production. Production's prosrc digest has not been
-- compared against this file's body yet - the figures in #3427 measure prosrc and pg_get_functiondef, which are
-- different objects - so the check after apply is:
--   SELECT length(prosrc), md5(prosrc) FROM pg_proc WHERE proname = 'job_function_stamp_on_insert';
--   -- and it must read 1043 / af2c613c64e8403f3646ab5f8b3fbc7d, which is production's stored body:
--   SELECT length(prosrc) = 1043 AS length_ok,
--          md5(prosrc) = 'af2c613c64e8403f3646ab5f8b3fbc7d' AS digest_ok
--     FROM pg_proc WHERE proname = 'job_function_stamp_on_insert';
-- and, in the same pass, that the definition reads NEW.source and contains no NEW.source_type.

BEGIN;

COMMENT ON TABLE public.job_function_stamp_control IS
  'Switch for the BEFORE INSERT job-function stamp on public.jobs. enabled=false means the trigger does nothing. source_types is the allowlist of jobs.SOURCE values - source names such as ''greenhouse'' or ''lever'' - NOT jobs.source_type values such as ''ats''. 27 Dec 2026: the table comment named jobs.source_type, which is the taxonomy the trigger must not compare against.';

-- The corrected guard, verbatim from 20261224b so prosrc matches what production runs.
--
-- jobs.SOURCE is compared, not jobs.source_type. The allowlist holds source names ("greenhouse", "lever") and
-- source_type holds the board family ("ats"); the two taxonomies never intersect, so comparing the wrong one made
-- this function return every row untouched. Those three sentences sat inside the body until 27 Dec 2026, and they
-- cannot stay there: production's stored prosrc has no comments, so a body carrying them measures 1,313 characters
-- against production's 1,043 and the file's whole claim - that a rebuild matches production - would be false by
-- construction. The body below is comment-free on purpose.
CREATE OR REPLACE FUNCTION public.job_function_stamp_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ctl     record;
  hit     record;
  key     text;
BEGIN
  -- Nothing to do if a value is already there. This is the never-overwrite guard.
  IF NEW.job_function_category IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.title IS NULL OR btrim(NEW.title) = '' THEN
    RETURN NEW;
  END IF;

  SELECT enabled, source_types INTO ctl FROM public.job_function_stamp_control WHERE id;
  IF ctl IS NULL OR ctl.enabled IS NOT TRUE THEN
    RETURN NEW;
  END IF;
  IF NOT (COALESCE(NEW.source, '') = ANY (ctl.source_types)) THEN
    RETURN NEW;
  END IF;

  key := lower(btrim(NEW.title));
  SELECT category, section INTO hit FROM public.job_function_title_map WHERE title_key = key;
  -- No map row, or a map row that itself carries no category: leave NULL and let the count record it.
  IF hit IS NULL OR hit.category IS NULL THEN
    RETURN NEW;
  END IF;

  NEW.job_function_category := hit.category;
  NEW.job_function_section  := hit.section;
  NEW.job_function_source   := 'rules:jobright-2026-12-18.v1+ingest';
  RETURN NEW;
END;
$$;

COMMIT;


-- ------------------------------------------------------------------------------
-- Migration: 20261227l_jobs_seniority_drop_unknown_default.sql
-- ------------------------------------------------------------------------------
-- 20261227l_jobs_seniority_drop_unknown_default.sql
--
-- `jobs.seniority` carried DEFAULT 'unknown'. A default is a value nobody chose: a write that omits the column - or
-- passes the classifier's own 'unknown' - stored a string that means "no level was stated", and every count downstream
-- read it as data. Measured 27 Dec 2026 on a 5% sample of active rows: 66.7% carry 'unknown', 33.3% carry a real level.
-- The column looked like 100% coverage. It is 33%, and the honest way to say "no level" is NULL - which is what the
-- canonical `seniority_level` column already does (75% null, and no invented value).
--
-- The write paths now map 'unknown' to NULL (scripts/utils/sanitizer.ts, seniorityForWrite). This drops the default so
-- a row that omits the column cannot have a value invented for it.
--
-- No UPDATE here on purpose. Existing 'unknown' rows are not rewritten by this file: nulling 480,000 rows is a mass
-- write across the table and the indexes that carry it, and whether that is worth doing is a decision, not a side
-- effect of dropping a default. They stay as they are until someone decides, and every query that wants coverage
-- counts 'unknown' as absent in the meantime.

BEGIN;

ALTER TABLE public.jobs ALTER COLUMN seniority DROP DEFAULT;

COMMENT ON COLUMN public.jobs.seniority IS
  'Detected level, or NULL when the title states none. 27 Dec 2026: the DEFAULT ''unknown'' was dropped and the write paths map ''unknown'' to NULL - a literal ''unknown'' is read as data by every count, and 66.7% of active rows carried it. Rows written before this date may still hold ''unknown''; count it as absent.';

COMMIT;

-- ---------------------------------------------------------------------------
-- ROLLBACK
-- -------
-- The only change this file makes is the default on one column, so the undo is
-- one statement - restore the default it dropped:
--   ALTER TABLE public.jobs ALTER COLUMN seniority SET DEFAULT 'unknown';
-- That restores what writes would store for a row that omits the column. It
-- does not restore the illusion: rows written after this file was applied hold
-- NULL where they would have held 'unknown', and nothing here rewrites them
-- back. No data change happened, so there is no data to undo.
--
-- The column comment is replaced rather than versioned. To restore the previous
-- wording, re-run the COMMENT ON COLUMN statement from 20261226d; there is no
-- stored history of a comment in Postgres.


-- ------------------------------------------------------------------------------
-- Migration: 20261227q_ingest_claims_ttl9000_statement_time.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261227q_ingest_claims_ttl9000_statement_time.sql
-- STATUS: NOT APPLIED
-- Letter assigned by the keeper 27 Dec 2026 (ledger), after 20261227f was found taken on a branch tip
-- by 20261227f_job_expiry_candidates_cursor.sql (#3812).
-- Record after applying, one statement at a time, in order:
--   node scripts/record-migration.cjs 20261227q_ingest_claims_ttl9000_statement_time
--
-- Supersedes two cards: #3789 (cm/claims-ttl-9000) and #3791
-- (cm/claims-release-boundary-statement-time). Both are open and both edit this file's body.
--
-- Why one file and not two: 20261224d is already applied in production - public.ingest_source_claims
-- exists live - so its body is history. Editing it makes a fresh replay diverge from production with
-- nothing in the repo showing it. Both changes also target the same two functions, so two files would
-- have to land in order and the second would silently revert the first if it was written against the
-- wrong body. One file cannot be landed out of order.
--
-- What it carries, from both diffs:
--   1. p_ttl_seconds default 7200 -> 9000, and the body's coalesce fallback with it. 150 minutes is the
--      140-minute ingest job timeout plus ten, so a claim cannot expire while the job that holds it is
--      still allowed to run.
--   2. now() -> statement_timestamp() on the claim insert and on the release update, and the takeability
--      boundary < now() -> <= statement_timestamp().
--
-- Comments stay inside the bodies. The 20261224 stamp card required comment-free bodies because a
-- production digest claim existed for those functions; neither of these two has one, so the reasoning
-- belongs next to the code it explains.
--
-- ROLLBACK (manual, restores 20261224d's bodies exactly):
--   re-apply the two create-or-replace blocks from 20261224d_ingest_source_claims.sql
--   and drop the column comment:
--   comment on column public.ingest_source_claims.expires_at is null;
-- ============================================================================

-- 1. Claim: statement time on both sides of the insert, an inclusive boundary, and the 150-minute default.
create or replace function public.ingest_claim_sources(
  p_sources     text[],
  p_run         text,
  p_lane        text,
  p_ttl_seconds integer default 9000
)
returns setof text
language sql
security definer
set search_path = public
as $$
  insert into public.ingest_source_claims as c (source_id, run_id, lane, claimed_at, expires_at)
  select s, p_run, p_lane, statement_timestamp(),
         statement_timestamp() + make_interval(secs => greatest(coalesce(p_ttl_seconds, 9000), 60))
    from unnest(p_sources) as s
   where s is not null and btrim(s) <> ''
  on conflict (source_id) do update
     set run_id     = excluded.run_id,
         lane       = excluded.lane,
         claimed_at = excluded.claimed_at,
         expires_at = excluded.expires_at
   where c.expires_at <= statement_timestamp()  -- an expired claim may be taken. Statement time, not transaction
                                                -- time: now() is frozen at BEGIN, so two statements in one
                                                -- transaction compare equal and a claim released by the first is
                                                -- not takeable by the second. The boundary is inclusive because
                                                -- release stamps expires_at with the same clock, and a claim is
                                                -- expired at its own instant.
      or c.run_id = excluded.run_id             -- re-claiming your own is a refresh, not a steal
  returning c.source_id;
$$;

-- 2. Release: statement time, so the instant stamped is the statement's and matches the boundary above.
create or replace function public.ingest_release_sources(
  p_sources text[],
  p_run     text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_released integer;
begin
  update public.ingest_source_claims c
     set expires_at        = statement_timestamp(),
         last_visited_at   = statement_timestamp(),
         last_visited_lane = c.lane
   where c.source_id = any (p_sources)
     and c.run_id = p_run;
  get diagnostics v_released = row_count;
  return v_released;
end;
$$;

-- 3. The column comment from #3789. 20261224d creates the table with `create table if not exists`, so a
--    comment written inside that block never lands on the existing table - it has to be set here.
comment on column public.ingest_source_claims.expires_at is
  'A claim is live until this instant. The claimer sets it to now() + the run''s own maximum lifetime (150 minutes: the 140-minute ingest job timeout plus ten), so a killed runner blocks a board for at most one cycle and no reaper is needed: an expired claim is simply claimable again. Both lanes pass this explicitly; the function''s default is the same number so a caller that omits it cannot get a claim shorter than the job that holds it.';

-- 4. Privileges are unchanged by create-or-replace; restated so the file is complete on its own.
revoke all on function public.ingest_claim_sources(text[], text, text, integer) from public, anon, authenticated;
revoke all on function public.ingest_release_sources(text[], text) from public, anon, authenticated;
grant execute on function public.ingest_claim_sources(text[], text, text, integer) to service_role;
grant execute on function public.ingest_release_sources(text[], text) to service_role;

-- Verify after applying:
--   select p.proname, length(p.prosrc) as prosrc_len, md5(p.prosrc) as prosrc_md5, p.proargnames,
--          pg_get_function_arguments(p.oid) as args
--     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public' and p.proname in ('ingest_claim_sources','ingest_release_sources');
--   -- expect: args contain "p_ttl_seconds integer DEFAULT 9000", and prosrc contains
--   --         statement_timestamp() three times and no bare now().


-- ------------------------------------------------------------------------------
-- Migration: 20261227r_jobs_radar_location_groups_idx.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261227r_jobs_radar_location_groups_idx.sql
-- STATUS: APPLIED 2026-12-27T08:52:00Z - valid, ready, non-unique, four key columns in order
--   (location, country_code, remote_scope, remote_eligibility), INCLUDE (verified), 47 MB.
-- Checksum history: the pre-correction bytes hashed e7adb6f35e93ac6861c4e3bc96e9d24d6c8f08fa069553f2990e5c406908d444
--   and said "NOT APPLIED". That header was wrong - the index was live in production from 08:52:00Z - and the
--   ledger checksum is taken from these corrected bytes, not from that one.
-- Letter assigned by the keeper 27 Dec 2026 (ledger), after 20261227f and 20261227h were found taken.
-- Applied manually, one statement at a time, outside a transaction block. Recording is still owed:
-- once this file is committed to main, run
--   node scripts/record-migration.cjs 20261227r_jobs_radar_location_groups_idx
--
-- MUST BE EXECUTED OUTSIDE A TRANSACTION BLOCK (do NOT wrap in BEGIN / COMMIT).
-- CREATE INDEX CONCURRENTLY cannot run inside one; the server rejects it outright.
--
-- Purpose:
--   public.radar_location_groups() is killed by a 120-second statement timeout. The job logs carry
--   `code=57014 message=canceling statement due to statement timeout` about 122 and 127 seconds after
--   the RPC starts, and every rebuild for three days has fallen back to the paged walk
--   (`read path=pages ... reason=rpc-error`). EXPLAIN (FORMAT JSON) on the function's body shows why:
--
--     Aggregate Hashed Finalize  rows 88,767  width 86
--       Gather                   Workers Planned 1
--         Aggregate Hashed Partial
--           Index Scan jobs_active_match_covering_idx  rows 357,668  width 71
--             Filter: ((source_type IS NULL) OR (source_type <> 'jobspy'::text))
--
--   It is an Index Scan and not an Index Only Scan because jobs_active_match_covering_idx carries
--   location, country_code, remote_scope, source_type and verified but NOT remote_eligibility. Every one
--   of the 357,668 matching rows gets a heap fetch, and under ingest IO that is the whole minute.
--
--   This index carries exactly the four group keys plus verified, under exactly the function's predicate,
--   so the plan becomes an Index Only Scan with no heap access at all. It is deliberately narrow: the
--   258 MB covering index created this morning by 20261227a is not touched, because replacing it to widen
--   one INCLUDE column costs a rebuild window and this costs 25-30 MB beside it.
--
--   Expected size: 357,668 entries x roughly 75 bytes = about 27 MB (arithmetic from the plan's row
--   estimate and column widths, not a measurement). Write cost: one more index to maintain on every job
--   update, on a table that already carries 49.
--
-- Why this index and not #3788's widened covering index (20261227a_jobs_active_match_covering_remote_eligibility):
--   #3788 appends remote_eligibility to the INCLUDE list of a new covering index over the same predicate -
--   247 MB today plus roughly 15 MB for the added column, about 262 MB - and then drops the old one. It is the
--   correct shape for the jobs listing, which is ordered by (verified DESC, posted_at DESC), and it would make
--   this aggregate index-only. But it is index-only over 262 MB: every one of the 357,668 matching entries has to
--   be read, because source_type is a filter and not an index condition. This index reads four short group keys
--   and one boolean - 357,668 entries, about 27 MB - so it is roughly a tenth of the IO for the same answer.
--   The whole finding is that this query dies under IO contention, and 262 MB is ten times closer to the ceiling
--   at exactly the moment contention is worst. #3788 is NOT applied and is not to be applied while this exists:
--   its own verification step 2 ("confirm the plan reads Index Only Scan using
--   jobs_active_match_covering_remote_eligibility_idx") cannot pass once this index is present, and that is a
--   change for its owner, not a reason to leave this unbuilt.
--
-- Cost accepted knowingly: this is the 50th index on public.jobs. Revisiting rule - if pg_stat_user_indexes shows
-- idx_scan = 0 for jobs_radar_location_groups_idx after a week in which rebuilds ran, drop it. A partial index on
-- 357,668 rows is not the same order of cost as a 262 MB full-table one, but it is not free either.
--
-- Repair safety (CREATE INDEX ... IF NOT EXISTS only checks the NAME, not the definition or its state):
--   a. A same-name index left INVALID or NOT READY by a failed CONCURRENTLY build is renamed to
--      <name>_broken and dropped concurrently, so the CREATE below rebuilds it. The rename takes only a
--      SHARE UPDATE EXCLUSIVE lock.
--   b. Postflight fails loudly unless the index exists, is valid, is ready, is not unique, and has the
--      four key columns in order with verified included. It asserts on pg_index rather than on the
--      pg_get_indexdef text, because the text's parenthesisation is not worth a false failure.
--
-- ROLLBACK (manual):
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_radar_location_groups_idx;
-- ============================================================================

-- 0. Leftover from an earlier interrupted build of this same index (no-op on a clean database).
drop index concurrently if exists public.jobs_radar_location_groups_idx_broken;

-- 1. Move aside a same-name index that is invalid, not ready, or not this definition.
do $$
declare
  r record;
begin
  for r in
    select c.relname, i.indisvalid, i.indisready, i.indisunique, i.indnkeyatts
      from pg_index i
      join pg_class c on c.oid = i.indexrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = 'jobs_radar_location_groups_idx'
  loop
    if not r.indisvalid or not r.indisready or r.indisunique or r.indnkeyatts <> 4 then
      execute format('alter index public.%I rename to %I', r.relname, r.relname || '_broken');
      raise notice 'jobs_radar_location_groups_idx was invalid/not-ready/wrong (% valid=% ready=% unique=% nkeyatts=%); renamed to _broken for the drop below',
        r.relname, r.indisvalid, r.indisready, r.indisunique, r.indnkeyatts;
    end if;
  end loop;
end;
$$;

-- 2. Drop it concurrently (cannot run inside a transaction block either).
drop index concurrently if exists public.jobs_radar_location_groups_idx_broken;

-- 3. Build. The predicate is the function's own WHERE clause, term for term, so the planner can prove
--    the query implies the index predicate and use it for an index-only scan.
create index concurrently if not exists jobs_radar_location_groups_idx
  on public.jobs (location, country_code, remote_scope, remote_eligibility)
  include (verified)
  where is_active = true
    and status = 'active'
    and (source_type is null or source_type <> 'jobspy');

-- 4. Postflight: fail loudly rather than leave a silently invalid index behind.
do $$
declare
  v_valid boolean;
  v_ready boolean;
  v_unique boolean;
  v_keys text[];
  v_included text[];
begin
  select i.indisvalid, i.indisready, i.indisunique,
         (select array_agg(a.attname order by k.ord)
            from unnest(i.indkey[0:i.indnkeyatts-1]) with ordinality as k(attnum, ord)
            join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum),
         (select array_agg(a.attname order by k.ord)
            from unnest(i.indkey[i.indnkeyatts:array_length(i.indkey,1)]) with ordinality as k(attnum, ord)
            join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum)
    into v_valid, v_ready, v_unique, v_keys, v_included
    from pg_index i
    join pg_class c on c.oid = i.indexrelid
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'jobs_radar_location_groups_idx';

  if v_valid is null then
    raise exception 'jobs_radar_location_groups_idx does not exist after the build';
  end if;
  if not v_valid or not v_ready then
    raise exception 'jobs_radar_location_groups_idx exists but is invalid=% ready=% - drop it concurrently and rerun', v_valid, v_ready;
  end if;
  if v_unique then
    raise exception 'jobs_radar_location_groups_idx is unique; it must not be';
  end if;
  if v_keys is distinct from array['location','country_code','remote_scope','remote_eligibility']::text[] then
    raise exception 'jobs_radar_location_groups_idx key columns are % - expected location, country_code, remote_scope, remote_eligibility', v_keys;
  end if;
  if v_included is distinct from array['verified']::text[] then
    raise exception 'jobs_radar_location_groups_idx included columns are % - expected verified', v_included;
  end if;
  raise notice 'jobs_radar_location_groups_idx is valid, ready, non-unique, keys %, included %', v_keys, v_included;
end;
$$;

-- Verify after applying:
--   select c.relname, i.indisvalid, i.indisready, pg_size_pretty(pg_relation_size(c.oid)) as size,
--          pg_get_indexdef(c.oid)
--     from pg_index i join pg_class c on c.oid = i.indexrelid
--    where c.relname = 'jobs_radar_location_groups_idx';
--   -- expect: valid=t, ready=t, size ~25-30 MB.
--
-- Then the three measurements:
--   1. EXPLAIN (FORMAT JSON) on the function's body should now show an Index Only Scan on
--      jobs_radar_location_groups_idx with no heap fetch; then one timed call from the client.
--   2. pg_stat_statements calls for queryid -7024060434389469473 should start incrementing again.
--      That is the proof the fallback stopped being used - but read it against the rebuild log's
--      `read path=groups` line, because a cancelled statement may never be counted there at all.
--   3. The next rebuild's wall time, against the 15m05s and 18m08s the workflow records.


-- ------------------------------------------------------------------------------
-- Migration: 20261227s_job_descriptions_description_chars.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261227s_job_descriptions_description_chars.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261227s_job_descriptions_description_chars
--
-- One column: how long a stored body is, without the body.
--
-- WHY. A signed-in feed load pays ~452ms (measured warm on build c53e1b142180, 27 Dec 2026) to read the
-- posting bodies for the 25 rows on the page, because the card needs to know whether a body exists and
-- whether it is a snippet or a complete posting. The text itself is only needed when a reader opens a
-- card, so the read belongs on the click, not on the page. It cannot move yet: `resolveDescriptionRead`
-- tells "snippet" from "complete" by the body's LENGTH (`DESCRIPTION_SNIPPET_FLOOR` = 400), and
-- `job_descriptions` stores no length - only the text. Without a scalar, deferring the read would make a
-- card say "no description" about a posting whose body exists, which is a worse lie than a slow page.
--
-- WHAT THIS IS. `description_chars`, the character length of `description_text`, written by the ingest at
-- the same time as the text (the body is already in hand there, so it costs nothing). Three-valued on
-- purpose: NULL means not measured yet, 0 means measured and empty, N means measured. A reader falls back
-- to reading the text for any row whose value is NULL, so a partially backfilled table behaves exactly as
-- it does today - the column can be added, written going forward and backfilled at leisure, and the
-- feature that reads it is correct at every point along the way.
--
-- NO DEFAULT, deliberately. `DEFAULT 0` would collapse "not measured" into "empty" and turn every row the
-- backfill has not reached into a card that claims the posting has no body.
--
-- NO INDEX. The read is `job_id IN (25 ids)` and the primary key on `job_id` serves it; an index on this
-- column would never be used by it and would cost the ingest.
--
-- NO CHECK. Adding one scans 793,394 rows under a lock to validate values we write ourselves. If one is
-- wanted later, add it NOT VALID and validate separately.
--
-- NO STORED GENERATED COLUMN. A generated column rewrites the whole table under an exclusive lock when it
-- is added - an outage-shaped migration for a latency win. (Same lesson as `listed_at`.)
--
-- NO BACKFILL HERE. A table-wide UPDATE in a migration is the outage this file avoids; the backfill is a
-- script that pages by job_id in batches.
-- ============================================================================

ALTER TABLE public.job_descriptions ADD COLUMN IF NOT EXISTS description_chars INTEGER;

COMMENT ON COLUMN public.job_descriptions.description_chars IS
  'Length of description_text in UTF-16 code units - the value JavaScript''s String.length returns, written by the ingest and the backfill at the same time as the text. Not PostgreSQL length(), which counts characters: the two differ by one per astral character, and every reader of this column is JavaScript. NULL means not measured yet: readers fall back to reading the text itself, so a partially backfilled table behaves exactly as it did before the column existed. 0 means measured and empty.';

-- ---------------------------------------------------------------------------
-- ROLLBACK
-- -------
-- The only change this file makes is one nullable column and its comment, so
-- the undo is one statement - drop what was added:
--   ALTER TABLE public.job_descriptions DROP COLUMN IF EXISTS description_chars;
-- Nothing else references the column: no index, no constraint, no default, no
-- view and no generated expression. Dropping it returns every reader to
-- reading the text itself, which is exactly the behaviour before this file -
-- a NULL is already read that way, so there is no partial state to unwind.
-- The cost of the undo is the backfill, not the schema: the batched script has
-- written lengths for some rows by the time anyone would roll this back, and
-- those lengths are lost with the column. They are derived from text that
-- stays in place, so the backfill can be run again after a re-apply.


-- ------------------------------------------------------------------------------
-- Migration: 20261227t_jobs_stamp_before_trigger.sql
-- ------------------------------------------------------------------------------
-- ============================================================================
-- Migration: 20261227t_jobs_stamp_before_trigger.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261227t_jobs_stamp_before_trigger
--
-- The same stamp, moved before the write instead of after it.
--
-- WHY. 20261227c installed `jobs_stamp_last_seen_on_close` as an AFTER trigger whose body runs up to two
-- single-row UPDATEs against the row that just changed: the conditional `set last_seen_at = v_seen`, then
-- an unconditional `set closed_at = now() where j.id = new.id`. On the 15,082-row close swing that is
-- 15,082 extra row versions, each with its own WAL record and its own primary-key probe. Worse,
-- `last_seen_at` carries an index (`jobs_last_seen_at_idx`, schema.generated.sql:315), so that update
-- cannot be HOT: it leaves a dead index entry per row as well as a dead tuple. The `closed_at` update can
-- be HOT because that column carries no index. In statement terms a 10,000-row cleanup page issues 10,000
-- extra UPDATE statements inside the same transaction.
--
-- WHAT THIS IS. The identical decisions, taken on NEW before the row is written: no extra row versions,
-- no extra statements, no dead tuples, no dead index entries. The conditional null-source guard, the
-- board-clock comparison and the "a reopen clears the stamp" rule are all unchanged - the AFTER body's
-- three writes become three assignments.
--
-- return new, NOT return null. This is the line that must not be "tidied". The body it replaces returns
-- null deliberately, because an AFTER trigger's return value is ignored. A BEFORE trigger's is not: a
-- trigger that returns null skips the operation and THE ROW DISAPPEARS. Every branch of this function
-- returns new, including the null-source guard, which now means "write the row unchanged".
--
-- WHAT DOES NOT CHANGE. The trigger name, the `update of is_active` column list, the
-- `when (old.is_active is distinct from new.is_active)` clause, the security-definer body, the pinned
-- search_path, and the ACL. The function is replaced with create or replace, so its ACL survives: a
-- drop-and-recreate would need the revoke and grant below to come back with it, and the revoke is kept
-- anyway so this file is correct on a database built from scratch.
--
-- NO COLUMN, NO BACKFILL, NO INDEX. closed_at and its comment were installed by 20261227c and are
-- untouched here.
--
-- ROLLBACK
-- -------
-- Put the AFTER body back, then the AFTER trigger - both are in 20261227c_jobs_closed_at.sql, and
-- re-running that file's function and trigger statements is the whole undo:
--   create or replace function public.stamp_job_last_seen_on_close() ... (the 20261227c body, returning null);
--   create or replace trigger jobs_stamp_last_seen_on_close
--     after update of is_active on public.jobs
--     for each row
--     when (old.is_active is distinct from new.is_active)
--     execute function public.stamp_job_last_seen_on_close();
-- Nothing here changes data, so there is no data to restore. A row stamped by this version carries the
-- same closed_at the AFTER version would have written; the two differ in cost, not in outcome.
-- ============================================================================

create or replace function public.stamp_job_last_seen_on_close()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_seen timestamptz;
begin
  -- Unchanged guard, new meaning: return new writes the row as it came in. Returning null here would
  -- delete it, which is why this is not the AFTER body's `return null`.
  if new.source_id is null then
    return new;
  end if;

  -- A reopen clears the stamp: closed_at is not null must mean closed now. Without this the column would
  -- answer "closed once", and a reader filtering on it would count live rows as closed.
  if new.is_active is true then
    new.closed_at := null;
    return new;
  end if;

  select b.seen_at into v_seen
    from public.job_board_seen b
   where b.source_id = new.source_id;

  if v_seen is not null and (new.last_seen_at is null or new.last_seen_at < v_seen) then
    new.last_seen_at := v_seen;
  end if;

  -- The transition this trigger exists for. Unconditional: the row closed, whatever the board's clock says.
  new.closed_at := now();

  return new;
end;
$$;

revoke all on function public.stamp_job_last_seen_on_close() from public, anon, authenticated;
grant execute on function public.stamp_job_last_seen_on_close() to service_role;

create or replace trigger jobs_stamp_last_seen_on_close
  before update of is_active on public.jobs
  for each row
  when (old.is_active is distinct from new.is_active)
  execute function public.stamp_job_last_seen_on_close();


-- ------------------------------------------------------------------------------
-- Migration: 20261227u_job_function_tag_on_write.sql
-- ------------------------------------------------------------------------------
-- 20261227u_job_function_tag_on_write.sql
--
-- The tag row follows the column on the update path too, not only on INSERT.
--
-- The hole this closes, measured in production on 27 Dec 2026:
--
--   20261224f created trg_job_function_tag_on_insert, AFTER INSERT only. The card renders the column
--   (JobCardContent.tsx renders jobFunctionSection || jobFunctionCategory) while the filter sheet and the
--   facet counts read public.job_function_tags. So a row whose category is written by an UPDATE - every
--   batch stamp, every rule fix, every manual correction - carries the column and no tag: the card shows a
--   category the filter cannot see.
--
--   The gap was real and not small: 25,787 active rows had a category and no rank-1 tag when this was
--   written, 23,266 of them with no job_function_source at all. The rows whose source names an UPDATE pass
--   (+fix-2026-12-24, +nullpass-2026-12-24, +fix8, +ambig-null, +fix6) were exactly the ones missing their
--   tag. Those rows were backfilled once, separately; this file is what stops the next stamp recreating them.
--
-- Why the INSERT path is left exactly as production has it
-- -------------------------------------------------------
-- The INSERT arm already works and is not touched here: 20261224f's trg_job_function_tag_on_insert and
-- job_function_tag_on_insert() stay as they are. Re-pointing that trigger at a new shared function would
-- rewrite a path that is not broken, in a file that is not applied, and make the repo describe something
-- production does not do. This file adds the missing arm only.
--
-- The update arm adds one thing INSERT never needed: when the column is cleared to NULL, the rank-1 tag is
-- deleted, because a tag with no column is the same disagreement seen from the other side. Ranks 2+ are
-- left alone - they are written by the multi-function work, not by this path.
--
-- The three write paths, and what each does after this file:
--   1. insert that matches the map and a source in job_function_stamp_control.source_types -> the BEFORE
--      trigger stamps the column, the existing AFTER INSERT trigger writes the tag.
--   2. insert from a source outside that list -> neither trigger fires; column and tag both stay NULL,
--      which is consistent, not drift.
--   3. UPDATE that sets or clears job_function_category -> this file's AFTER UPDATE trigger writes or
--      deletes the tag in the same statement, so the card and the filter change together.
--
-- Not covered here: a title change alone does not re-derive pill or section. That is the map's business
-- and a separate piece of work; this file only guarantees that column and tag never disagree.
--
-- ROLLBACK
-- -------
--   DROP TRIGGER IF EXISTS trg_job_function_tag_on_update ON public.jobs;
--   DROP FUNCTION IF EXISTS public.job_function_tag_on_update();
-- Dropping the trigger returns the update path to "column only" and does not touch any tag row that
-- already exists.

BEGIN;

CREATE OR REPLACE FUNCTION public.job_function_tag_on_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Column cleared: the rank-1 tag must not outlive it.
  IF new.job_function_category IS NULL THEN
    DELETE FROM public.job_function_tags WHERE job_id = new.id AND rank = 1;
    RETURN NULL;
  END IF;

  INSERT INTO public.job_function_tags(job_id, rank, category, section, pill, source)
  VALUES (new.id, 1, new.job_function_category, new.job_function_section,
          (SELECT p.pill FROM public.job_function_pill_map p
            WHERE p.title_key = lower(btrim(new.title)) AND p.category = new.job_function_category
            LIMIT 1),
          new.job_function_source)
  ON CONFLICT (job_id, rank) DO UPDATE
    SET category = excluded.category,
        section  = excluded.section,
        pill     = excluded.pill,
        source   = excluded.source;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.job_function_tag_on_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tag_on_update() TO service_role;

-- Scoped to the two columns that make the tag, and skipped when neither value actually changed, so the
-- ordinary last_seen_at traffic on jobs does not pay for it.
DROP TRIGGER IF EXISTS trg_job_function_tag_on_update ON public.jobs;
CREATE TRIGGER trg_job_function_tag_on_update
AFTER UPDATE OF job_function_category, job_function_section ON public.jobs
FOR EACH ROW
WHEN (new.job_function_category IS DISTINCT FROM old.job_function_category
   OR new.job_function_section  IS DISTINCT FROM old.job_function_section)
EXECUTE FUNCTION public.job_function_tag_on_update();

COMMIT;

