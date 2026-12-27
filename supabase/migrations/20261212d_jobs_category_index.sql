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
