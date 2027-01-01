-- ============================================================================
-- Migration: 20270101p_job_function_title_map_rule_version.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20270101p_job_function_title_map_rule_version
--
-- Each row of the title map says which version of the rules wrote it (row 385).
--
-- WHY. public.job_function_title_map decides the category of every new job, and its 435,216 rows exist only in production.
-- The classifier that built it in December is not in this repository. `rule` says which branch fired and not which version
-- of the rules it belonged to, so a row written today looks like one from December.
--
-- THE VALUES
--   baseline-2027-01-01   the row was there before this column. What it holds is defined by the export
--                         (scripts/export-job-function-title-map.ts), and not by any rule file.
--   anything else         the version string of the rule file that wrote the row last.
--   NULL                  written by something that does not say. The export counts these, and there should be none.
--
-- COST. The first statement gives the existing rows their value through the catalogue: no table rewrite and no row touched. It
-- locks the table for an instant, and the ingest stamp reads this table, so it gives up after 3 seconds rather than queue.
--
-- ONE STATEMENT AT A TIME. Where the SQL surface takes one statement per request and no transaction, leave out BEGIN, SET
-- LOCAL and COMMIT and send the rest in order. Each can be run again. Until the second one has run, a new row is called
-- `baseline-2027-01-01` too, so send them together.
--
-- The code works with or without this column.
--
-- ROLLBACK
--   ALTER TABLE public.job_function_title_map DROP COLUMN IF EXISTS rule_version;
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE public.job_function_title_map ADD COLUMN IF NOT EXISTS rule_version text DEFAULT 'baseline-2027-01-01';

ALTER TABLE public.job_function_title_map ALTER COLUMN rule_version DROP DEFAULT;

COMMENT ON COLUMN public.job_function_title_map.rule_version IS
  'The version of the rules that wrote this row last. baseline-2027-01-01: it was there before the column, and the export defines it. NULL: the writer did not say.';

COMMIT;
