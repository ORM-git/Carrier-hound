-- =============================================================================
-- Migration: 20261201e_job_repost_columns.sql   (NOT APPLIED - owner applies after approval)
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261201e_job_repost_columns
--
-- Checklist row 80 (repost model): two nullable/defaulted columns on public.jobs so the guarded
-- expiry contract (src/lib/ingestion/expiryPolicy.ts, guarded-expiry-v1) can persist that a
-- reactivated job is a REPOST of an earlier expired row, not a brand-new arrival.
--   reposted_at  timestamptz, NULL until the first repost; the instant the repost was seen.
--   repost_count integer NOT NULL DEFAULT 0; 0 = never reposted.
-- first_seen_at is deliberately NOT touched by a repost: it stays the first sighting.
-- No data is backfilled; existing rows are simply repost_count = 0, reposted_at = NULL.
--
-- Idempotent: safe to run twice. Rollback at the end of this file (drops both columns).
-- =============================================================================

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS reposted_at timestamptz,
  ADD COLUMN IF NOT EXISTS repost_count integer NOT NULL DEFAULT 0;

-- Repost counts never go negative, and reposted_at is only set once a repost exists.
-- Both constraints are guarded so re-running this file does not fail.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_repost_count_nonnegative' AND conrelid = 'public.jobs'::regclass) THEN
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_repost_count_nonnegative CHECK (repost_count >= 0) NOT VALID;
    ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_repost_count_nonnegative;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_repost_consistent' AND conrelid = 'public.jobs'::regclass) THEN
    ALTER TABLE public.jobs ADD CONSTRAINT jobs_repost_consistent CHECK (reposted_at IS NULL OR repost_count > 0) NOT VALID;
    ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_repost_consistent;
  END IF;
END $$;

-- =============================================================================
-- Rollback (DESTRUCTIVE once the wiring lands: drops repost data written after wiring; before
-- the wiring the columns hold only defaults, so it loses nothing):
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_repost_count_nonnegative;
--   ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_repost_consistent;
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS reposted_at, DROP COLUMN IF EXISTS repost_count;
-- =============================================================================
