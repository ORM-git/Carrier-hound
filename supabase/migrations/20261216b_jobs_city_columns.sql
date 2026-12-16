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
