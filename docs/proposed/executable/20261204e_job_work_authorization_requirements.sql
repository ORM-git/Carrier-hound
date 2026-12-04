-- =============================================================================
-- Migration: 20261204e_job_work_authorization_requirements.sql   (NOT APPLIED - owner applies after approval)
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261204e_job_work_authorization_requirements
--
-- Row 29: one nullable jsonb column on public.jobs for what the posting STATES about visa sponsorship,
-- citizenship, security clearance and work authorisation (src/lib/jobs/workAuthorizationRequirements.ts,
-- work-authorization-requirements-v1). Ingestion writes it ONLY when WORK_AUTH_REQUIREMENTS_ENABLED=true AND this
-- column exists (probed). No backfill; existing rows stay NULL (= never extracted). No index: nothing filters on it.
-- Shape: {version, sponsorship|citizenship|clearance|workAuthorization: {status, quotes[], reason, ambiguous}}
-- Idempotent: safe to run twice. Rollback at the end of this file.
-- =============================================================================

-- PREFLIGHT (read-only). Expect: 0 rows.
-- SELECT column_name FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'work_authorization_requirements';

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS work_authorization_requirements jsonb;

-- VERIFICATION (read-only). Expect 1 row: work_authorization_requirements | jsonb.
-- SELECT column_name, data_type FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'work_authorization_requirements';

-- =============================================================================
-- Rollback (loses values written after the flag was turned on):
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS work_authorization_requirements;
-- =============================================================================
