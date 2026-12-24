-- 20261224b_jobs_skills_source.sql
--
-- One additive column: which extractor wrote a row's skills.
--
-- Why: the skills backfill fills only rows whose array is empty, and a later pass may replace a row's
-- skills under tightened rules. Without a per-row marker the two vintages are indistinguishable in the
-- data, and the undo for a pass has to be derived from a log rather than stated as a value.
--
--   update public.jobs set skills = '{}', skills_source = null
--   where skills_source = 'extract-2026-12-24.v1';
--
-- That statement is the reason the column exists: an exact undo, by value, without a side table.
--
-- NULL means "written before this column existed, or not written by an extractor pass" - the 53,825
-- rows that carry skills today keep NULL and stay distinguishable from anything this pass writes.

BEGIN;

ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS skills_source text;

COMMENT ON COLUMN public.jobs.skills_source IS
  'Which extractor pass wrote public.jobs.skills, e.g. extract-2026-12-24.v1. NULL on rows written before this column existed or by an adapter''s own skill list. A row is only ever written by a pass when its skills array was empty, so this value also says "this pass filled it".';

COMMIT;
