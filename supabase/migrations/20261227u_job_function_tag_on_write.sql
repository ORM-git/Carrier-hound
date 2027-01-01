-- 20261227u_job_function_tag_on_write.sql
--
-- REPLACED by 20270101n_job_function_tags_follow_column.sql (1 Jan 2027), which also follows a title change. Do not apply
-- this file after that one.
--
-- The tag row follows the column on the update path too, not only on INSERT.
--
-- The hole this closes, measured in production on 27 Dec 2026:
--
--   20261224f created trg_job_function_tag_on_insert, AFTER INSERT only. The card renders the column
--   (JobCardContent.tsx renders jobFunctionSection || jobFunctionCategory) while the filter sheet and the
--   facet counts read public.job_function_tags. So a row whose category is written by an UPDATE - every
--   batch stamp, every rule fix, every manual correction - carries the column and no tag: the card shows a
--   category the filter cannot see.
--
--   The gap was real and not small: 25,787 active rows had a category and no rank-1 tag when this was
--   written, 23,266 of them with no job_function_source at all. The rows whose source names an UPDATE pass
--   (+fix-2026-12-24, +nullpass-2026-12-24, +fix8, +ambig-null, +fix6) were exactly the ones missing their
--   tag. Those rows were backfilled once, separately; this file is what stops the next stamp recreating them.
--
-- Why the INSERT path is left exactly as production has it
-- -------------------------------------------------------
-- The INSERT arm already works and is not touched here: 20261224f's trg_job_function_tag_on_insert and
-- job_function_tag_on_insert() stay as they are. Re-pointing that trigger at a new shared function would
-- rewrite a path that is not broken, in a file that is not applied, and make the repo describe something
-- production does not do. This file adds the missing arm only.
--
-- The update arm adds one thing INSERT never needed: when the column is cleared to NULL, the rank-1 tag is
-- deleted, because a tag with no column is the same disagreement seen from the other side. Ranks 2+ are
-- left alone - they are written by the multi-function work, not by this path.
--
-- The three write paths, and what each does after this file:
--   1. insert that matches the map and a source in job_function_stamp_control.source_types -> the BEFORE
--      trigger stamps the column, the existing AFTER INSERT trigger writes the tag.
--   2. insert from a source outside that list -> neither trigger fires; column and tag both stay NULL,
--      which is consistent, not drift.
--   3. UPDATE that sets or clears job_function_category -> this file's AFTER UPDATE trigger writes or
--      deletes the tag in the same statement, so the card and the filter change together.
--
-- Not covered here: a title change alone does not re-derive pill or section. That is the map's business
-- and a separate piece of work; this file only guarantees that column and tag never disagree.
--
-- ROLLBACK
-- -------
--   DROP TRIGGER IF EXISTS trg_job_function_tag_on_update ON public.jobs;
--   DROP FUNCTION IF EXISTS public.job_function_tag_on_update();
-- Dropping the trigger returns the update path to "column only" and does not touch any tag row that
-- already exists.

BEGIN;

CREATE OR REPLACE FUNCTION public.job_function_tag_on_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Column cleared: the rank-1 tag must not outlive it.
  IF new.job_function_category IS NULL THEN
    DELETE FROM public.job_function_tags WHERE job_id = new.id AND rank = 1;
    RETURN NULL;
  END IF;

  INSERT INTO public.job_function_tags(job_id, rank, category, section, pill, source)
  VALUES (new.id, 1, new.job_function_category, new.job_function_section,
          (SELECT p.pill FROM public.job_function_pill_map p
            WHERE p.title_key = lower(btrim(new.title)) AND p.category = new.job_function_category
            LIMIT 1),
          new.job_function_source)
  ON CONFLICT (job_id, rank) DO UPDATE
    SET category = excluded.category,
        section  = excluded.section,
        pill     = excluded.pill,
        source   = excluded.source;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.job_function_tag_on_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tag_on_update() TO service_role;

-- Scoped to the two columns that make the tag, and skipped when neither value actually changed, so the
-- ordinary last_seen_at traffic on jobs does not pay for it.
DROP TRIGGER IF EXISTS trg_job_function_tag_on_update ON public.jobs;
CREATE TRIGGER trg_job_function_tag_on_update
AFTER UPDATE OF job_function_category, job_function_section ON public.jobs
FOR EACH ROW
WHEN (new.job_function_category IS DISTINCT FROM old.job_function_category
   OR new.job_function_section  IS DISTINCT FROM old.job_function_section)
EXECUTE FUNCTION public.job_function_tag_on_update();

COMMIT;
