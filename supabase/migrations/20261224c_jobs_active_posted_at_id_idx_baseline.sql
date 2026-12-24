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
