-- =============================================================================
-- Migration: 20261204f_job_occupation_columns.sql   (NOT APPLIED - owner applies after approval)
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261204f_job_occupation_columns
--
-- Rows 24 and 15: four nullable columns on public.jobs for the title-only occupation classifier
-- (src/lib/jobs/occupationClassifier.ts, occupation-v1). Ingestion writes them ONLY when
-- OCCUPATION_CLASSIFIER_ENABLED=true AND these columns exist (probed). No backfill; existing rows stay NULL.
--   normalized_title    text   normalizeTitle() output
--   occupation_code     text   a CANONICAL_CATEGORIES slug, or NULL when unclassifiable
--   occupation_reason   text   why occupation_code is NULL (NULL when a code is set)
--   occupation_evidence jsonb  [{phrase, slug}] that decided or competed
-- Employer industry is NOT stored here (it stays companies.category).
-- Idempotent: safe to run twice. Rollback at the end of this file.
-- =============================================================================

-- PREFLIGHT (read-only). Expect: 0 rows (none of the columns exist yet).
-- SELECT column_name FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'jobs'
--    AND column_name IN ('normalized_title','occupation_code','occupation_reason','occupation_evidence');

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS normalized_title text,
  ADD COLUMN IF NOT EXISTS occupation_code text,
  ADD COLUMN IF NOT EXISTS occupation_reason text,
  ADD COLUMN IF NOT EXISTS occupation_evidence jsonb;

-- A code and a null-reason are mutually exclusive once written; NULL/NULL is "never classified".
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_occupation_code_xor_reason' AND conrelid = 'public.jobs'::regclass) THEN
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_occupation_code_xor_reason
      CHECK (occupation_code IS NULL OR occupation_reason IS NULL) NOT VALID;
    ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_occupation_code_xor_reason;
  END IF;
END $$;

-- Facet/filter lookups by code. CONCURRENTLY cannot run inside a transaction block: run this statement alone.
CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_occupation_code_idx ON public.jobs (occupation_code) WHERE occupation_code IS NOT NULL;

-- VERIFICATION (read-only). Expect 4 rows, then (after one ingest run with the flag on) classified > 0.
-- SELECT column_name, data_type FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'jobs'
--    AND column_name IN ('normalized_title','occupation_code','occupation_reason','occupation_evidence');

-- =============================================================================
-- Rollback (drops only what this file adds; loses occupation values written after the flag was turned on):
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_occupation_code_idx;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_occupation_code_xor_reason;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS normalized_title, DROP COLUMN IF EXISTS occupation_code,
--     DROP COLUMN IF EXISTS occupation_reason, DROP COLUMN IF EXISTS occupation_evidence;
-- =============================================================================
