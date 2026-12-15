-- ============================================================================
-- analyze_after_ingest: a failure has to leave a record, not just a warning.
--
-- Why: the function runs ANALYZE on the three hot tables after every ingest. It had no
-- statement_timeout of its own, so it inherited the role default, and on public.jobs (about
-- 664k rows) the ANALYZE did not finish inside it. The failure went into
--   EXCEPTION WHEN OTHERS THEN RAISE WARNING ...
-- and the caller logged it as "non-fatal", so a step that never completed looked like a step
-- that did not matter. Planner statistics on the hottest table went stale, and a stale plan on
-- jobs is a sequential scan over 632k rows where an index-only scan on
-- jobs_active_match_covering_idx belongs.
--
-- Two changes:
--   1. SET statement_timeout = '120s' on the function itself. The ANALYZE takes about 68s
--      measured, so 120s has room and is still bounded.
--   2. The exception handler writes a row to public.error_events (route
--      'analyze_after_ingest') before it warns. The insert is best effort: if it fails, the
--      warning still goes out, so this can never make the caller fail.
--
-- Applied live on 2026-12-11 as the bare statement
--   ALTER FUNCTION public.analyze_after_ingest() SET statement_timeout = '120s';
-- This migration is the durable version of both changes for any environment built from files.
--
-- Revert: restore the previous definition (no SET clause, warning only). See the rollback block
-- at the bottom.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.analyze_after_ingest()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '120s'
AS $fn$
DECLARE
  started timestamptz := clock_timestamp();
BEGIN
  ANALYZE public.jobs;
  ANALYZE public.job_descriptions;
  ANALYZE public.companies;
EXCEPTION WHEN OTHERS THEN
  BEGIN
    INSERT INTO public.error_events (occurred_at, route, error_message, stack_hash, count)
    VALUES (
      now(),
      'analyze_after_ingest',
      format('ANALYZE failed after %s: %s', clock_timestamp() - started, SQLERRM),
      md5('analyze_after_ingest'),
      1
    );
  EXCEPTION WHEN OTHERS THEN
    NULL; -- the record is best effort; the warning below is the last resort
  END;
  RAISE WARNING 'analyze_after_ingest failed: %', SQLERRM;
END;
$fn$;

REVOKE ALL ON FUNCTION public.analyze_after_ingest() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.analyze_after_ingest() TO service_role;

-- ============================================================================
-- ROLLBACK (run manually):
--
-- CREATE OR REPLACE FUNCTION public.analyze_after_ingest()
-- RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
-- AS $fn$
-- BEGIN
--   ANALYZE public.jobs;
--   ANALYZE public.job_descriptions;
--   ANALYZE public.companies;
-- EXCEPTION WHEN OTHERS THEN
--   RAISE WARNING 'analyze_after_ingest failed: %', SQLERRM;
-- END;
-- $fn$;
-- ============================================================================
