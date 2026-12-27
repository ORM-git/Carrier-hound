-- 20261227l_jobs_seniority_drop_unknown_default.sql
--
-- `jobs.seniority` carried DEFAULT 'unknown'. A default is a value nobody chose: a write that omits the column - or
-- passes the classifier's own 'unknown' - stored a string that means "no level was stated", and every count downstream
-- read it as data. Measured 27 Dec 2026 on a 5% sample of active rows: 66.7% carry 'unknown', 33.3% carry a real level.
-- The column looked like 100% coverage. It is 33%, and the honest way to say "no level" is NULL - which is what the
-- canonical `seniority_level` column already does (75% null, and no invented value).
--
-- The write paths now map 'unknown' to NULL (scripts/utils/sanitizer.ts, seniorityForWrite). This drops the default so
-- a row that omits the column cannot have a value invented for it.
--
-- No UPDATE here on purpose. Existing 'unknown' rows are not rewritten by this file: nulling 480,000 rows is a mass
-- write across the table and the indexes that carry it, and whether that is worth doing is a decision, not a side
-- effect of dropping a default. They stay as they are until someone decides, and every query that wants coverage
-- counts 'unknown' as absent in the meantime.

BEGIN;

ALTER TABLE public.jobs ALTER COLUMN seniority DROP DEFAULT;

COMMENT ON COLUMN public.jobs.seniority IS
  'Detected level, or NULL when the title states none. 27 Dec 2026: the DEFAULT ''unknown'' was dropped and the write paths map ''unknown'' to NULL - a literal ''unknown'' is read as data by every count, and 66.7% of active rows carried it. Rows written before this date may still hold ''unknown''; count it as absent.';

COMMIT;

-- ---------------------------------------------------------------------------
-- ROLLBACK
-- -------
-- The only change this file makes is the default on one column, so the undo is
-- one statement - restore the default it dropped:
--   ALTER TABLE public.jobs ALTER COLUMN seniority SET DEFAULT 'unknown';
-- That restores what writes would store for a row that omits the column. It
-- does not restore the illusion: rows written after this file was applied hold
-- NULL where they would have held 'unknown', and nothing here rewrites them
-- back. No data change happened, so there is no data to undo.
--
-- The column comment is replaced rather than versioned. To restore the previous
-- wording, re-run the COMMENT ON COLUMN statement from 20261226d; there is no
-- stored history of a comment in Postgres.
