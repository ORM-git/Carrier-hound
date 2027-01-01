-- 20261227a_drop_orphan_job_function_count_rpc.sql
--
-- Drops public.jobs_matching_job_function_count(text[], text[], text[]), created by 20261224e and superseded on
-- 24 Dec 2026 by the route-side count in src/app/api/jobs/job-functions/count/route.ts.
--
-- WHY IT GOES, measured on production 27 Dec 2026 (PostgreSQL 17.6):
--
--   1. It has no caller. In pg_stat_statements since its 2026-12-24T00:40:38.79969Z reset - 3.08 days - not one
--      PostgREST statement names this function. Every row that names it is an agent probe (the 32,127.2 ms
--      EXPLAIN ANALYZE entry included), so the 20-30 s maxima previously attributed to it are not user traffic.
--
--   2. Its declared ceiling does nothing. The function carries SET statement_timeout TO '900ms'. statement_timeout
--      is armed when a statement starts, and a function-level SET cannot bound the statement it is running inside:
--      a probe with the caller's statement_timeout at 0 ran 11,218.8 ms inside a function declaring the same clause
--      and completed. A declaration that reads like protection and enforces nothing is worse than no declaration,
--      because the next reader counts it as protection.
--
--      CORRECTED 1 Jan 2027 (row 457): that holds for a call from SQL, which is what was measured. PostgREST applies a
--      function's own limit to the transaction before the call, so over REST the 900ms does hold. Reasons 1 and 3 stand.
--
--   3. Two comments in this repo already said it was gone - the count route's docblock ("The function has been
--      dropped from the database") and 20261224h - while production still carried it. This migration makes the
--      database agree with the comments. The comments are corrected in the same change, because a comment that
--      contradicts the catalog gets read as fact.
--
-- NOT IDEMPOTENT ON PURPOSE. `DROP FUNCTION IF EXISTS` would succeed against a signature that does not exist,
-- prove nothing, and leave this file's claim true only in this file. The block below asserts the function is present
-- with this exact signature, so a mismatch fails loudly here instead of quietly doing nothing.
--
-- Not touched here: public.jobs_matching_job_function_filter_count (20261226a) is a different function, and
-- public.jobs_matching_job_function_pill_count (20261224h) is the pill count the route does call.
--
-- ROLLBACK: re-run 20261224e_job_function_count_rpc.sql. It is CREATE OR REPLACE plus COMMENT and the grants, so it
-- restores the function exactly as it was.

DO $do$
BEGIN
  IF to_regprocedure('public.jobs_matching_job_function_count(text[], text[], text[])') IS NULL THEN
    RAISE EXCEPTION 'jobs_matching_job_function_count(text[], text[], text[]) is not present with this signature, so this drop would be a no-op. Check the live signature in pg_proc before changing this migration.';
  END IF;
END
$do$;

DROP FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]);
