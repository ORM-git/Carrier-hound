-- ============================================================================
-- Migration: 20261228a_index_maintenance_log.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261228a_index_maintenance_log
--
-- Why this table exists: the weekly index maintenance now rebuilds ONE index per
-- run with REINDEX INDEX CONCURRENTLY, driven by scripts/reindex-concurrently.ts.
-- "One per run" needs a record of which index was rebuilt when, or the plan has
-- to pick by size and the largest index is rebuilt every week while the other
-- twenty-two are never touched.
--
-- Append-only on purpose: one row per rebuild, never updated. The plan reads the
-- newest row per index, so a failed rebuild followed by a good one leaves both
-- rows and the history stays readable.
--
-- It is its own table rather than a row in cron_run_logs because cron_run_logs is
-- purged at 90 days (20261106a_data_retention.sql, "cron_run_logs: keep 90 days"),
-- so history kept there would disappear from under the policy.
--
-- Access: service role only. No policies, because no reader needs this and the
-- cron runner writes it with the service key.
--
-- Rollback (run manually):
--   DROP TABLE IF EXISTS public.index_maintenance_log;
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.index_maintenance_log (
  id BIGSERIAL PRIMARY KEY,
  index_name TEXT NOT NULL,
  schema_name TEXT NOT NULL,
  table_name TEXT NOT NULL,
  last_reindexed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_size_bytes BIGINT,
  last_duration_ms INTEGER
);

CREATE INDEX IF NOT EXISTS idx_index_maintenance_log_index_name
  ON public.index_maintenance_log (index_name, last_reindexed_at DESC);

ALTER TABLE public.index_maintenance_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.index_maintenance_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.index_maintenance_log TO service_role;

COMMENT ON TABLE public.index_maintenance_log IS
  'One row per index rebuilt by the weekly concurrent reindex, append-only. The plan reads the newest row per index so a weekly run walks the whole set instead of rebuilding the largest index every week.';
