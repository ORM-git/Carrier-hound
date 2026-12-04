-- =============================================================================
-- Migration: 20261204g_job_supplemental_structured_columns.sql   (NOT APPLIED - owner applies after approval)
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261204g_job_supplemental_structured_columns
--
-- Row 84 (owner decision for #1143, 4 Dec: YES). Two nullable columns on public.jobs holding ONLY an adapter's
-- structured recruiter / easy-apply value. Ingestion writes them ONLY when SUPPLEMENTAL_JOB_FIELDS_ENABLED=true AND
-- these columns exist (probed). NULL = the source states nothing; never inferred from prose, title or apply URL.
-- Today no adapter maps either field (Lever and Ashby public payloads have none), so every written value is NULL.
-- No backfill, no default, no index. Idempotent: safe to run twice. Rollback at the end of this file.
-- =============================================================================

-- PREFLIGHT (read-only). Expect: 0 rows.
-- SELECT column_name FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name IN ('recruiter', 'easy_apply');

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS recruiter text;
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS easy_apply boolean;

-- VERIFICATION (read-only). Expect 2 rows: easy_apply | boolean | YES | NULL, recruiter | text | YES | NULL.
-- SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name IN ('recruiter', 'easy_apply')
--  ORDER BY column_name;

-- =============================================================================
-- Rollback (loses any values written after the flag was turned on):
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS recruiter;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS easy_apply;
-- =============================================================================
