-- ============================================================================
-- Migration: 20261211d_drop_legacy_source_key_uniqueness.sql
-- STATUS: NOT APPLIED
-- Record after applying manually in the Supabase SQL editor:
--   node scripts/record-migration.cjs 20261211d_drop_legacy_source_key_uniqueness
--
-- Purpose:
--   Remove every uniqueness object on public.jobs (source, source_job_id).
--   `source` holds the adapter name (greenhouse, lever, ...), not the board, so the
--   same short requisition id legitimately repeats across boards: 200,070 rows with
--   source='greenhouse' span 3,533 distinct source_ids. Any write touching two boards
--   collided on this key - ingest run 48710019307 failed with HTTP 409, SQLSTATE 23505,
--   constraint jobs_source_source_job_id_unique, which is the outage this removes.
--   The authoritative write identity is idx_jobs_source_id_source_job_id_uniq
--   (source_id, source_job_id) WHERE both NOT NULL, created in 20261116b and
--   re-asserted in 20261116e behind a duplicate guard. No production write path uses
--   ON CONFLICT (source, source_job_id): the colliding writes errored rather than
--   conflicted, and canonicalJobWrite.ts targets the canonical index.
--
-- State this migration reconciles:
--   Production (2026-12-11): the index was dropped by the owner, so statement 1 is a
--     no-op there and statements 2 and 3 match nothing.
--   From scratch: 20261001_filter_upgrades creates jobs_source_source_job_id_unique,
--     20261001_ingestion_pipeline drops it but adds the same rule as the UNIQUE
--     constraint jobs_source_source_job_id_key, and 20261116b adds it again as
--     idx_jobs_source_vendor_source_job_id_uniq. Without this file a fresh database
--     keeps the outage under one of those two names.
--
-- Run OUTSIDE a transaction block, one statement at a time: statement 1 and 2 are
-- CONCURRENTLY. Statement 3 takes ACCESS EXCLUSIVE on public.jobs for a metadata-only
-- change - milliseconds, but it queues behind in-flight queries, so run it in a quiet
-- window or with a lock_timeout and retry.
-- ============================================================================

-- 1. Legacy vendor-key index (production: already dropped 2026-12-11).
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_source_source_job_id_unique;

-- 2. Same rule, added by 20261116b, never dropped anywhere in the repo.
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_source_vendor_source_job_id_uniq;

-- 3. Same rule as a UNIQUE constraint, added by 20261001_ingestion_pipeline:35.
--    Metadata-only drop; cannot use CONCURRENTLY.
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_source_source_job_id_key;

-- ============================================================================
-- Verify - expect exactly one row, the canonical partial unique index:
--   SELECT c.relname, i.indisunique, i.indisvalid, pg_get_indexdef(c.oid)
--     FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--    WHERE i.indrelid = 'public.jobs'::regclass
--      AND pg_get_indexdef(c.oid) LIKE '%source_job_id%';
--
-- ROLLBACK (restores the pre-2026-12-11 state, including the outage):
--   CREATE UNIQUE INDEX IF NOT EXISTS jobs_source_source_job_id_unique
--     ON public.jobs (source, source_job_id)
--     WHERE source IS NOT NULL AND source_job_id IS NOT NULL;
--   ALTER TABLE public.jobs ADD CONSTRAINT jobs_source_source_job_id_key
--     UNIQUE (source, source_job_id);
--
-- NOTE: 20261116d:62-70 raises unless a unique CONSTRAINT named
-- jobs_source_source_job_id_unique or jobs_source_source_job_id_key exists. A fresh
-- build still passes because that check runs before this file, but re-running
-- 20261116d after this migration will now fail by design.
-- ============================================================================
