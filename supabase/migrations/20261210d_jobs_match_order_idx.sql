-- ============================================================================
-- Migration: 20261210d_jobs_match_order_idx.sql
-- STATUS: NOT APPLIED - apply this standalone statement in autocommit mode,
-- outside BEGIN/COMMIT, DO blocks, functions or transactional migration runners.
-- Review docs/concurrent-covering-index.md before applying, then record:
--   node scripts/record-migration.cjs 20261210d_jobs_match_order_idx
--
-- Database row: jobs-list speed. Companion files in the same set:
--   20261210c_jobs_list_order_idx.sql    (plain date order)
--   20261210e_jobs_country_order_idx.sql (sparse country shapes)
-- Each file is one statement and must be applied separately.
--
-- What this does:
--   Serves the default sort. /api/jobs/search defaults to sortBy=match, and that order leads with verified
--   (src/app/api/jobs/search/route.ts, matchLeadsWithVerified):
--     ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC  LIMIT pageSize + 1
--   A btree can only be walked in one order, so the plain date index in 20261210c cannot serve this one; verified
--   has to lead. Without it the match sort keeps sorting the whole filtered set on every uncached page.
--
-- Why no NULLS clause on verified:
--   The route orders `verified` with ascending: false and no nullsFirst, which is plain `verified DESC`, and a DESC
--   btree column defaults to NULLS FIRST. Leaving it unqualified matches. `posted_at` does need NULLS LAST written
--   out, because the route passes nullsFirst: false and a DESC column defaults the other way.
--
-- Why the predicate is status = 'active':
--   Every list query constrains status = 'active' equality, and the jobs_public view only implies that one
--   (it filters `is_active = true OR status = 'active'`). is_active is filtered by the route too, so it is an
--   INCLUDE column rather than part of the predicate, matching 20261106n and 20261001_filter_upgrades.sql.
--
-- Why the INCLUDE list is exactly these columns:
--   These are the predicates the route evaluates per candidate (is_active, source_type from VISIBLE_SOURCE_FILTER,
--   country_code, category, remote, remote_scope, remote_eligibility, job_type). In the index, a rejected candidate
--   costs an index tuple instead of a heap fetch. Payload columns stay out on purpose: the walk stops at about
--   pageSize matches, so the heap is touched ~51 times.
--
-- Relationship to 20261106n_covering_index_jobs_list.sql:
--   NOT APPLIED, keyed on (first_seen_at DESC, id DESC) for src/lib/api/jobs.ts. It cannot serve this order.
--   This file does not replace or supersede it; do not drop anything.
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
--   where n.nspname = 'public' and c.relname = 'jobs_active_match_order_idx';
--   Then EXPLAIN (ANALYZE, BUFFERS) /api/jobs/search?country_code=IN&category=logistics&page=1&limit=50 (sortBy
--   defaults to match) and confirm the plan walks this index in order and stops at the LIMIT.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_match_order_idx
  ON public.jobs (verified DESC, posted_at DESC NULLS LAST, id DESC)
  INCLUDE (
    is_active,
    source_type,
    country_code,
    category,
    remote,
    remote_scope,
    remote_eligibility,
    job_type
  )
  WHERE status = 'active';

-- ============================================================================
-- ROLLBACK (run manually as one autocommit statement, never in a transaction):
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_match_order_idx;
-- ============================================================================
