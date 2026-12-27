-- 20261227b_job_function_tag_on_write.sql
--
-- The tag row follows the column on every write path, not only on INSERT.
--
-- The hole this closes, measured in production on 27 Dec 2026:
--
--   20261224c created trg_job_function_tag_on_insert, AFTER INSERT only. The card renders the column
--   (JobCardContent.tsx renders jobFunctionSection || jobFunctionCategory) while the filter sheet and the
--   facet counts read public.job_function_tags. So a row whose category is written by an UPDATE - every
--   batch stamp, every rule fix, every manual correction - carries the column and no tag: the card shows a
--   category the filter cannot see.
--
--   The gap was real and not small: 25,787 active rows had a category and no rank-1 tag when this was
--   written, 23,266 of them with no job_function_source at all. The rows the log names as UPDATE passes
--   (+fix-2026-12-24, +nullpass-2026-12-24, +fix8, +ambig-null, +fix6) were exactly the ones missing their
--   tag. Those rows were backfilled separately, once; this file is what stops the next stamp from
--   recreating them.
--
-- One function, both triggers
-- ---------------------------
-- job_function_tag_on_write() replaces job_function_tag_on_insert() and is attached to INSERT and to
-- UPDATE OF job_function_category, job_function_section. The INSERT behaviour is unchanged (same upsert,
-- same pill lookup by lower(btrim(title)) and category). The UPDATE arm adds one thing INSERT never
-- needed: when the column is cleared to NULL, the rank-1 tag is deleted, because a tag with no column is
-- the same disagreement seen from the other side. Ranks 2+ are left alone - they are written by the
-- multi-function work, not by this path.
--
-- The three write paths, and what each does after this file:
--   1. greenhouse insert that matches the map   -> BEFORE trigger stamps the column, AFTER INSERT writes the tag.
--   2. non-greenhouse insert that matches the map -> same, as long as jobs.source is in
--      job_function_stamp_control.source_types (41 source names, enabled since 24 Dec 06:19Z). A source
--      outside that list is stamped by neither trigger: the column stays NULL and so does the tag, which
--      is consistent, not drift.
--   3. UPDATE that sets job_function_category -> this file's AFTER UPDATE trigger writes the tag in the
--      same statement, so the card and the filter change together.
--
-- Not covered here: a title change alone does not re-derive pill or section. That is the map's business
-- and a separate piece of work; this file only guarantees that column and tag never disagree.
--
-- ROLLBACK
-- -------
--   DROP TRIGGER IF EXISTS trg_job_function_tag_on_update ON public.jobs;
--   DROP TRIGGER IF EXISTS trg_job_function_tag_on_insert ON public.jobs;
--   CREATE TRIGGER trg_job_function_tag_on_insert AFTER INSERT ON public.jobs
--     FOR EACH ROW EXECUTE FUNCTION public.job_function_tag_on_insert();
--   DROP FUNCTION IF EXISTS public.job_function_tag_on_write();
--   -- then restore public.job_function_tag_on_insert() from 20261224c if it was dropped here.
-- Dropping the UPDATE trigger returns the update path to "column only" and does not touch any tag row
-- that already exists.

BEGIN;

CREATE OR REPLACE FUNCTION public.job_function_tag_on_write()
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

REVOKE ALL ON FUNCTION public.job_function_tag_on_write() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tag_on_write() TO service_role;

-- INSERT: same behaviour as 20261224c, through the one function.
DROP TRIGGER IF EXISTS trg_job_function_tag_on_insert ON public.jobs;
CREATE TRIGGER trg_job_function_tag_on_insert
AFTER INSERT ON public.jobs
FOR EACH ROW EXECUTE FUNCTION public.job_function_tag_on_write();

-- UPDATE: the path that was missing. Scoped to the two columns that make the tag, and skipped when
-- neither value actually changed, so the touch_job_last_seen traffic on jobs does not pay for it.
DROP TRIGGER IF EXISTS trg_job_function_tag_on_update ON public.jobs;
CREATE TRIGGER trg_job_function_tag_on_update
AFTER UPDATE OF job_function_category, job_function_section ON public.jobs
FOR EACH ROW
WHEN (new.job_function_category IS DISTINCT FROM old.job_function_category
   OR new.job_function_section  IS DISTINCT FROM old.job_function_section)
EXECUTE FUNCTION public.job_function_tag_on_write();

-- The insert-only function has no callers once the trigger above is repointed. Its body lives in
-- 20261224c, which is applied in production and is not edited; the ROLLBACK block restores the trigger.
DROP FUNCTION IF EXISTS public.job_function_tag_on_insert();

COMMIT;
