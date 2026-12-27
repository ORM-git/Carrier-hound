-- 20261227e_ingest_runs_finished_at_index.sql
--
-- The newest completed ingest, as one index scan instead of a growing seq scan.
--
-- WHAT READS IT: src/app/api/radar/route.ts decides whether the stored radar aggregate row is stale by comparing its
-- dataAsOf with the finish of the newest completed ingest, on every request that reaches the stored row. The read is
-- src/lib/jobs/ingestFreshness.ts newestCompletedIngest():
--
--   select finished_at, total_active, total_verified
--     from public.ingest_runs
--    where finished_at is not null and status in ('success', 'warning')
--    order by finished_at desc nulls last
--    limit 1;
--
-- WHAT IT COST BEFORE THIS INDEX, measured on production 27 Dec 2026 (PostgreSQL 17.6, 1,613 rows of which 1,612 carry
-- a finish):
--
--   Limit (actual time=1.379..1.380 rows=1) -> Sort (top-N heapsort, 25kB) -> Seq Scan on ingest_runs
--   (actual time=0.030..1.079 rows=1594, 19 removed by filter), Buffers: shared hit=166
--   Planning 2.129 ms, Execution 1.452 ms.
--
-- 1.45 ms is cheap today. What makes it worth an index is the shape, not the number: it is a seq scan over the run
-- history, the history grows by roughly one row per ingest run (~48 a day), and the read now happens on every radar
-- request that reaches the stored row rather than only when something rebuilds. The partial predicate is the same
-- filter the query applies, so the index holds only completed runs and the planner can walk it backwards for the
-- ordering without a sort.
--
-- NOT CONCURRENTLY, deliberately: the table is 1.6k rows, so the build is milliseconds and the SHARE lock it takes
-- blocks writes only for that instant. CONCURRENTLY cannot run inside a transaction block, and every path this project
-- has to the database wraps statements in one (PostgREST per request, the SQL editor per session), so a CONCURRENTLY
-- build here would fail to apply rather than be safer. The policy in docs/zero-downtime-migrations.md requires
-- CONCURRENTLY for public.jobs, which is the table whose index builds block ingest; this is not that table.
create index if not exists ingest_runs_finished_completed_idx
  on public.ingest_runs (finished_at desc)
  where finished_at is not null and status in ('success', 'warning');

comment on index public.ingest_runs_finished_completed_idx is
  'Newest completed ingest for the radar freshness gate (src/lib/jobs/ingestFreshness.ts). Partial on the same predicate the query uses, so the ordering is an index walk with no sort. Measured before: seq scan + top-N heapsort, 1.452 ms, 166 buffers at 1,613 rows on 27 Dec 2026.';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone). The index is additive: dropping it
-- returns the planner to the seq scan measured above, and nothing else changes.
--   drop index if exists public.ingest_runs_finished_completed_idx;
-- ============================================================================
