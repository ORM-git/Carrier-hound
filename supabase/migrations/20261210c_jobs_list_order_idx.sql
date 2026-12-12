-- ============================================================================
-- Migration: 20261210c_jobs_list_order_idx.sql
-- STATUS: NOT APPLIED - apply this standalone statement in autocommit mode,
-- outside BEGIN/COMMIT, DO blocks, functions or transactional migration runners.
-- Review docs/concurrent-covering-index.md before applying, then record:
--   node scripts/record-migration.cjs 20261210c_jobs_list_order_idx
--
-- Database row: jobs-list speed. Companion files in the same set:
--   20261210d_jobs_match_order_idx.sql   (verified-first order)
--   20261210e_jobs_country_order_idx.sql (sparse country shapes)
-- Each file is one statement and must be applied separately.
--
-- What this does:
--   Creates a partial btree that lets the public jobs list walk rows in the order it returns them and stop as
--   soon as it has a page. Today the page query is a bitmap heap scan over every candidate plus a top-N sort:
--   ~30,730 rows filtered, ~31k heap fetches, no early stop, measured 12.7s cold and 29.5s on a repeat
--   (src/lib/jobs/idFirstPage.ts, route.ts comment on the 57014 ladder).
--
-- Which query it serves (src/app/api/jobs/search/route.ts, buildSearchQuery):
--   ORDER BY posted_at DESC NULLS LAST, id DESC  LIMIT pageSize + 1
--   for every sort except sortBy=match, under whatever filter set the request carries.
--   The verified-first order is 20261210d; the sparse country shapes get their own walk in 20261210e.
--
-- Why NULLS LAST is written out:
--   The route orders `posted_at` with nullsFirst: false. A DESC btree column defaults to NULLS FIRST, and an
--   index that sorts nulls first cannot serve ORDER BY ... DESC NULLS LAST. Omitting it produces an index the
--   planner cannot use for this order.
--
-- Why the predicate is status = 'active':
--   Every list query constrains status = 'active' equality, and the jobs_public view only implies that one
--   (it filters `is_active = true OR status = 'active'`). The route also filters is_active, so it is an INCLUDE
--   column rather than part of the predicate: keeping the predicate immutable and minimal is the existing
--   convention (20261001_filter_upgrades.sql, 20261106n).
--
-- Why the INCLUDE list is exactly these columns:
--   The route evaluates these predicates for every candidate row: is_active, source_type (the
--   VISIBLE_SOURCE_FILTER OR clause, source_type.is.null OR source_type.neq.<hidden>), country_code, category,
--   remote, remote_scope, remote_eligibility, job_type, verified. With them in the index, a candidate that fails a
--   filter is rejected from the index tuple, so the walk can skip it without touching the heap. That is what turns
--   ~31k heap fetches into a walk that stops after a page.
--   Payload columns (title, location, company, salary, ...) are deliberately NOT included: the walk stops at about
--   pageSize matches, so the heap is touched ~51 times instead of ~31k, and a payload-covering index would only add
--   build time and disk.
--
-- Relationship to 20261106n_covering_index_jobs_list.sql:
--   That file is NOT APPLIED and is keyed on (first_seen_at DESC, id DESC) for src/lib/api/jobs.ts CARD_FIELDS.
--   This route orders by posted_at, so it cannot use that index even if it were applied. This file does not replace
--   or supersede it; do not drop anything.
--
-- Build cost: CONCURRENTLY avoids the write-blocking lock but performs extra scans, takes some locks and can wait
--   for existing transactions. It is not lock-free. Check disk headroom and that no other concurrent build on jobs is
--   running first. This is one executable statement: do not combine it with the companion files in one SQL-editor
--   batch, and do not use psql --single-transaction/-1.
--   A cancelled or failed concurrent build can leave an INVALID index under this name. IF NOT EXISTS does not repair
--   that: inspect pg_index.indisvalid first, then DROP INDEX CONCURRENTLY and retry as separate statements.
--
-- Verification after applying (read-only, separate statement):
--   select c.relname, i.indisvalid, pg_get_indexdef(c.oid) from pg_class c
--   join pg_namespace n on n.oid = c.relnamespace left join pg_index i on i.indexrelid = c.oid
--   where n.nspname = 'public' and c.relname = 'jobs_active_list_order_idx';
--   Then EXPLAIN (ANALYZE, BUFFERS) the guest URL the route builds for
--   /api/jobs/search?country_code=IN&category=logistics&sortBy=newest&page=1&limit=50 and confirm the plan walks
--   this index in order and stops at the LIMIT instead of sorting the whole filtered set.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_list_order_idx
  ON public.jobs (posted_at DESC NULLS LAST, id DESC)
  INCLUDE (
    is_active,
    source_type,
    country_code,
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
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_list_order_idx;
-- ============================================================================
