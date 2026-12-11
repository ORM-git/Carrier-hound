-- Migration: record the index the jobs_public read path depends on
-- Date: 2026-12-11
--
-- Why this file exists: public.jobs_active_posted_at_id_idx exists in production and in no
-- migration in this repository. A database built from the repository therefore has no index that
-- can serve the guest feed's ORDER BY, and the flattening in 20261211b would still sort roughly
-- 600k rows on every page. This records the index as production has it, taken from
-- pg_get_indexdef() on 2026-12-11.
--
-- Production, 2026-12-11: 39 MB, valid, ready, 10,216 index scans.
--
-- No-op on production, where the index already exists. Plain CREATE INDEX rather than CONCURRENTLY
-- because this builds nothing there, and it is inside the transaction with the rest of the change.
-- NEVER drop this index from production; the guest feed's latency depends on it.

BEGIN;

CREATE INDEX IF NOT EXISTS jobs_active_posted_at_id_idx
  ON public.jobs USING btree (posted_at DESC NULLS LAST, id DESC)
  WHERE ((is_active = true) AND (status = 'active'::text));

COMMIT;
