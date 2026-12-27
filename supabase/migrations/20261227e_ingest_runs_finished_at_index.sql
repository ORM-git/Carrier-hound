-- 20261227e_ingest_runs_finished_at_index.sql
--
-- The newest completed ingest, as one index scan instead of a growing seq scan with a sort.
--
-- WHAT READS IT: src/app/api/radar/route.ts decides whether the stored radar aggregate row is stale by comparing its
-- dataAsOf with the finish of the newest completed ingest, on every request that reaches the stored row. The read is
-- src/lib/jobs/ingestFreshness.ts newestCompletedIngest(), which is a PostgREST builder - `.select(...).in('status',
-- ['success','warning']).order('finished_at', {ascending: false, nullsFirst: false}).limit(1)` - so the statement that
-- actually runs is this, and this is what the index below is shaped against:
--
--   select finished_at, total_active, total_verified
--     from public.ingest_runs
--    where status in ('success', 'warning')
--    order by finished_at desc nulls last
--    limit 1;
--
-- Note what it does NOT filter: there is no `finished_at is not null` clause. An earlier version of this card quoted
-- one, which is the defect the reviewer caught - a partial index is usable only when the query's WHERE implies its
-- predicate, so a not-null predicate here would have been dead weight on a query that cannot imply it.
--
-- WHAT IT COST BEFORE THIS INDEX, measured on production 27 Dec 2026 (PostgreSQL 17.6, 1,613 rows of which 1,612 carry
-- a finish), for the statement above:
--
--   Limit (actual time=1.396..1.397 rows=1) -> Sort (top-N heapsort, 25kB, Sort Key: finished_at DESC NULLS LAST)
--   -> Seq Scan on ingest_runs (actual time=0.032..1.101 rows=1595, 18 removed by filter), Buffers: shared hit=166
--   Planning 2.662 ms, Execution 1.467 ms.
--
-- 1.47 ms is cheap today. What makes it worth an index is the shape, not the number: a seq scan over the run history,
-- plus a sort, on a history that grows about one row per ingest (~48 a day), read on every radar request that reaches
-- the stored row rather than only when something rebuilds.
--
-- The declared order is DESC NULLS LAST, not the column default: an index on (finished_at desc) sorts NULLS FIRST, so
-- it could not have served this query's ordering even if the predicate had matched. With the nulls-last order and the
-- status predicate, the index satisfies both the filter and the ORDER BY, so the plan is an index walk with no sort.
--
-- NOT CONCURRENTLY, deliberately: the table is 1.6k rows, so the build is milliseconds and the SHARE lock it takes
-- blocks writes only for that instant. CONCURRENTLY cannot run inside a transaction block, and every path this project
-- has to the database wraps statements in one (PostgREST per request, the SQL editor per session), so a CONCURRENTLY
-- build here would fail to apply rather than be safer. The policy in docs/zero-downtime-migrations.md requires
-- CONCURRENTLY for public.jobs, which is the table whose index builds block ingest; this is not that table.
create index if not exists ingest_runs_finished_completed_idx
  on public.ingest_runs (finished_at desc nulls last)
  where status in ('success', 'warning');

comment on index public.ingest_runs_finished_completed_idx is
  'Newest completed ingest for the radar freshness gate (src/lib/jobs/ingestFreshness.ts). Partial on the status filter the query uses and ordered DESC NULLS LAST to match its ORDER BY, so the plan is an index walk with no sort. Before it: seq scan + top-N heapsort, 1.467 ms, 166 buffers at 1,613 rows on 27 Dec 2026.';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone). The index is additive: dropping it
-- returns the planner to the seq scan and sort measured above, and nothing else changes.
--   drop index if exists public.ingest_runs_finished_completed_idx;
-- ============================================================================
