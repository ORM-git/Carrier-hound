-- ==============================================================================
-- Migration: 20261212d_jobs_category_index.sql
-- Date: 2026-12-12
-- Status: NOT APPLIED - owner must run this file in the Supabase SQL editor, then
--         record it with:  node scripts/record-migration.cjs 20261212d_jobs_category_index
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
