-- ============================================================================
-- Migration: 20261106q_analyze_after_ingest.sql
-- Status:    APPLIED 2026-12-11 - ledger sha256 89c2d4f6eb467b89de649520545a940b7e5c9d140c62b62108d0dee3415af056
--            The earlier revision said NOT APPLIED and was true when it was written:
--            the file was applied afterwards and recorded in public.schema_migrations
--            under that sha. The only thing wrong here was the header.
-- running after every ingest for weeks: pg_stat_statements records 23 calls at a 6,003ms mean for
-- public.analyze_after_ingest() in the window since 24 Dec 00:40:38Z, and a function cannot be called before it
-- exists. scripts/ingest.ts skips it with a warning until it is applied, so a missing function would have produced no
-- calls at all rather than 23. The status line was paperwork, not the state of the database - which is the same class
-- of defect as a config value read by no code: it is a claim nobody re-checked.
--   Recorded with: node scripts/record-migration.cjs 20261106q_analyze_after_ingest
--   Evidence: pg_stat_statements, public.analyze_after_ingest(), 23 calls, 6,003ms mean, window from 24 Dec 00:40:38Z.
--
-- Database row #73 (ANALYZE after bulk load).
--
-- Why: ingestion (scripts/ingest.ts, .github/workflows/ingest.yml) bulk
-- upserts jobs / job_descriptions / companies, but statistics refresh is
-- left to autovacuum (sheet evidence: "Relies on autovacuum; no manual
-- ANALYZE in ingestion scripts"). Stale stats right after a big load are
-- when bad plans appear (wrong join order on the freshly-rewritten hot
-- table). Plain ANALYZE is legal inside a function (only VACUUM is barred
-- from transaction blocks) and takes only a SHARE UPDATE EXCLUSIVE lock,
-- so reads and writes continue.
--
-- What this does:
--   public.analyze_after_ingest(): runs ANALYZE on the three tables the
--   ingestion pipeline rewrites. SECURITY DEFINER with pinned search_path
--   (house rule since 20261106p); service_role only. Fail-open per
--   audit/history convention: on error it raises a WARNING instead of
--   aborting the caller - a stats refresh must never fail an ingest run.
--
-- Caller: scripts/ingest.ts calls it once at the end of a live run
-- (skipped on --dry), and skips cleanly with a warning until this
-- migration is applied.
--
-- Rollback: see the commented block at the bottom.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.analyze_after_ingest()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  ANALYZE public.jobs;
  ANALYZE public.job_descriptions;
  ANALYZE public.companies;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'analyze_after_ingest failed: %', SQLERRM;
END;
$$;

REVOKE ALL ON FUNCTION public.analyze_after_ingest() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.analyze_after_ingest() TO service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.analyze_after_ingest();
-- ============================================================================
