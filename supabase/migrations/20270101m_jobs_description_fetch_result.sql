-- ============================================================================
-- Migration: 20270101m_jobs_description_fetch_result.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20270101m_jobs_description_fetch_result
--
-- One nullable column: how the last request for a posting's own page ended (row 335).
--
-- WHY. For several sources the description is not in the job list. It takes one more request per posting, and when that
-- request failed nothing recorded it: the row looked exactly like a posting whose page carries no text. So a count of
-- rows with no description could not say whether the source has nothing or we never got an answer.
-- Production has no such column: on 1 Jan 2027 no column of public.jobs matched '%fetch%'. public.job_fetch_evidence keeps
-- one row per BOARD fetch (pages, totals, complete or not) and names no job, so it cannot answer this.
--
-- VALUES
--   ok      the posting's page answered and carried text
--   empty   it answered and carried none
--   failed  no usable answer: an error, a refusal or a timeout
--   NULL    nobody has asked since this column was added. This is most rows: a source whose job list already carries the
--           description never asks, and the ones that do ask for a few postings a run.
--
-- It is the last result, not a claim about the stored text. A row can hold a description from an earlier run and say
-- `failed`, and that is the point.
--
-- COST. Adding a nullable column with no default changes the catalogue only: no table rewrite, no row touched. It takes an
-- ACCESS EXCLUSIVE lock on public.jobs for that instant, so lock_timeout makes it give up rather than queue readers
-- behind it. If it fails on the lock, run it again. The CHECK is NOT VALID: every row is NULL today, and validating it
-- would scan the table to prove that.
--
-- No index, no default, no trigger, no backfill. Writers probe for the column and skip it while it is missing, so the
-- code and this file can land in either order.
--
-- Writers: scripts/ingest.ts, scripts/backfill-source-descriptions.ts, scripts/scraper/run_ingestion.py.
--
-- ONE STATEMENT AT A TIME. Where the SQL surface takes one statement per request and no transaction, leave out BEGIN, SET
-- LOCAL and COMMIT and send the rest in order, when no long query is open on public.jobs. Every statement can be run again.
--
-- ROLLBACK
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS description_fetch_result;
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS description_fetch_result TEXT;

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_description_fetch_result_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_description_fetch_result_check
  CHECK (description_fetch_result IN ('ok', 'empty', 'failed')) NOT VALID;

COMMENT ON COLUMN public.jobs.description_fetch_result IS
  'How the last request for this posting''s own page ended: ok (it carried text), empty (it answered with none), failed (no usable answer). NULL means nobody has asked since the column was added (1 Jan 2027). It describes the last request, not the stored description.';

COMMIT;
