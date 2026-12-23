-- ============================================================================
-- Migration: 20261210e_jobs_country_order_idx.sql
-- STATUS: NOT APPLIED - apply this standalone statement in autocommit mode,
-- outside BEGIN/COMMIT, DO blocks, functions or transactional migration runners.
-- Review docs/concurrent-covering-index.md before applying, then record:
--   node scripts/record-migration.cjs 20261210e_jobs_country_order_idx
--
-- Database row: jobs-list speed. Companion files in the same set:
--   20261210c_jobs_list_order_idx.sql    (plain date order)
--   20261210d_jobs_match_order_idx.sql   (verified-first order)
-- Each file is one statement and must be applied separately.
--
-- What this does:
--   Serves the sparse country shapes, which are the ones that fail today. With a country picked the route adds
--   `country_code IN (code, 'XX')` (or country_code = code), and for a narrow country the walk in 20261210c has to
--   cross most of the table before it collects a page. Leading with country_code jumps straight to that country's
--   block and walks it in date order.
--   Measured today on prod: /api/jobs/search?country_code=IN&category=engineering&page=1&limit=50 answered in 30.83s
--   cold, and ?country_code=IN&category=logistics&sortBy=match answered 503 after 32.6s, twice.
--
-- Which order this serves:
--   ORDER BY posted_at DESC NULLS LAST, id DESC LIMIT pageSize + 1 with country_code constrained. That is every sort
--   except sortBy=match. The match sort (verified first) keeps its own walk in 20261210d and will not use this index;
--   for the country + match combination the planner can choose between this index and a sort, which is still better
--   than a bitmap heap scan over the whole table, and the EXPLAIN check below is what confirms which it picked.
--
-- Why country_code is a key column and not an INCLUDE column here:
--   An INCLUDE column cannot be walked in order. Only a key column lets the scan start at the country's block and
--   stop early. Every other predicate stays in INCLUDE for the reason in 20261210c: a rejected candidate then costs
--   an index tuple instead of a heap fetch.
--
-- Why the predicate is status = 'active':
--   Every list query constrains status = 'active' equality, and the jobs_public view only implies that one. is_active
--   is filtered by the route as well, so it is an INCLUDE column, matching 20261106n and 20261001_filter_upgrades.sql.
--
-- Build cost: CONCURRENTLY avoids the write-blocking lock but performs extra scans, takes some locks and can wait for
--   existing transactions. It is not lock-free. Check disk headroom and that no other concurrent build on jobs is
--   running first. One executable statement: do not combine it with the companion files in one SQL-editor batch, and
--   do not use psql --single-transaction/-1. A failed build can leave an INVALID index under this name; IF NOT EXISTS
--   does not repair that. Inspect pg_index.indisvalid, then DROP INDEX CONCURRENTLY and retry as separate statements.
--
-- Verification after applying (read-only, separate statement):
--   select c.relname, i.indisvalid, pg_get_indexdef(c.oid) from pg_class c
--   join pg_namespace n on n.oid = c.relnamespace left join pg_index i on i.indexrelid = c.oid
--   where n.nspname = 'public' and c.relname = 'jobs_active_country_order_idx';
--   Then EXPLAIN (ANALYZE, BUFFERS) /api/jobs/search?country_code=IN&category=engineering&sortBy=newest&page=1&limit=50
--   and confirm the plan starts in the country block, walks in date order and stops at the LIMIT.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_country_order_idx
  ON public.jobs (country_code, posted_at DESC NULLS LAST, id DESC)
  INCLUDE (
    is_active,
    source_type,
    category,
    remote,
    remote_scope,
    remote_eligibility,
    job_type,
    verified
  )
  WHERE status = 'active';

-- ============================================================================
-- ROLLBACK (run manually as one autocommit statement, never in a transaction):
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_country_order_idx;
-- ============================================================================
