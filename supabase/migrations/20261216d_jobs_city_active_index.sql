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
