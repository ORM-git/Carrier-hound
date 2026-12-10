-- ============================================================================
-- Migration: 20261211b_jobs_salary_min_usd_yearly_idx.sql
-- STATUS: NOT APPLIED - apply this standalone statement in autocommit mode,
-- outside BEGIN/COMMIT, DO blocks, functions or transactional migration runners.
-- Apply 20261211a first. Review docs/concurrent-covering-index.md, then record:
--   node scripts/record-migration.cjs 20261211b_jobs_salary_min_usd_yearly_idx
--
-- What this does:
--   A partial btree on the generated column so the min-salary range predicate (salary_min_usd_yearly >= T)
--   is one index range scan. Partial on status = 'active', the predicate every list query carries; rows with no
--   salary (NULL column) are left out of the index.
-- PRE:    select to_regclass('public.jobs_salary_min_usd_yearly_idx');   -- expect null
-- VERIFY: select indisvalid, indisready from pg_index where indexrelid = 'public.jobs_salary_min_usd_yearly_idx'::regclass;  -- both true
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_salary_min_usd_yearly_idx
  ON public.jobs (salary_min_usd_yearly)
  WHERE status = 'active' AND salary_min_usd_yearly IS NOT NULL;

-- ============================================================================
-- ROLLBACK (run manually as one autocommit statement, never in a transaction):
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_salary_min_usd_yearly_idx;
-- ============================================================================
