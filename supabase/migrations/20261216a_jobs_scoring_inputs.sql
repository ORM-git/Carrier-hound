-- 20261216a_jobs_scoring_inputs.sql
--
-- What a job row contributes to a match score, derived once per job instead of once per reader per request.
--
-- Why one jsonb and not two columns: the score reads two things out of a posting - the skills it evidences and the
-- years it states - and both come from the same text. Shipping only the skills moved the score on 3.4% to 17.4% of
-- 900 sampled rows (16 Dec), always upward for a senior reader and downward for a graduate. A schema that can hold one
-- without the other is a schema that will, so the pair travels as one value:
--
--   {"v": 1, "skills": ["Python", "SQL"], "requiredYearsMin": 8}
--
-- `v` is the derivation version. A reader that does not recognise it ignores the row and falls back to the text, which
-- is what makes changing the derivation safe: bump the version and every stored row is re-derived, never misread.
--
-- Null means the derivation has not run for this row. The feed keeps reading the description for those rows, so this
-- column can be added, backfilled and rolled out in any order without changing a single score.

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS scoring_inputs;
--
-- NOTE - what undoing costs: the column is additive and nullable and only the feed's lean scoring path reads it, so
-- dropping it changes no answer. Every row goes back to the description text it carries today, which is what every row
-- uses before the backfill runs anyway. What is lost is the work, not the data: the stored derivations go with the
-- column and the next backfill has to re-derive them from the descriptions, which is the expensive half - one pass
-- over the active corpus. So this is safe to undo and expensive to redo.
--
-- If only some rows need re-deriving, do NOT drop the column: bump SCORING_INPUTS_VERSION in
-- src/lib/jobs/scoringInputs.ts, which makes every stored value read as absent and re-derives on the next write,
-- with no migration at all.
-- ============================================================================

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS scoring_inputs jsonb;

COMMENT ON COLUMN public.jobs.scoring_inputs IS
  'Derived match-score inputs: {"v":1,"skills":string[],"requiredYearsMin":number|null}. Both fields are derived together from the same text; a reader that does not recognise v ignores the value and uses the row text.';

-- Backfill progress is answered by a count, not an index: the backfill reads rows WHERE scoring_inputs IS NULL and
-- nothing else queries this column by value, so no index is created here on purpose.
