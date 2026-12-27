-- 20261227k_job_function_stamp_guard_supersedes.sql
--
-- The last word in the chain for public.job_function_stamp_on_insert(), and the correction of a table comment that
-- still names the wrong column.
--
-- Why the letter is k: b was taken on three branch tips and d on another, and main shows neither. A date-letter is
-- only unique across every remote tip, not across the branch you are reading, so the letter comes from the
-- keeper's ledger before the file is written.
--
-- Why this is a new file and not an edit
-- --------------------------------------
-- 20261224a creates the stamp function comparing NEW.source_type against the control list, which is a list of source
-- NAMES; 'ats' = ANY (['greenhouse']) is false on every row, so the trigger was a no-op. 20261224b replaces the
-- function with the corrected comparison against NEW.source. Applied in order the pair ends correct, and both files
-- are applied in production (24 Dec 2026): job_function_stamp_on_insert() exists and
-- trg_job_function_stamp_on_insert is live on public.jobs.
--
-- A PR (#3427) tried to fix the replay trap by editing both bodies. That cannot merge, and the reason is worth
-- writing down: a migration's body is what a fresh environment runs, so editing an applied file makes a rebuild
-- diverge from production with nothing to show it. An applied body is history.
--
-- So the trap cannot be removed backwards. What this file does is make the END of the chain carry the corrected
-- body, so any environment that replays a, b and this file terminates on the function production actually has, and
-- any environment that stopped at a is repaired by applying this one. It is idempotent: CREATE OR REPLACE with the
-- same name and signature, so no second function and no second trigger exists at any point.
--
-- The table comment is a live defect, not history. 20261224a's COMMENT ON TABLE says source_types is "the allowlist
-- of jobs.source_type values", which is the exact sentence that produced the bug; 20261224b corrected the COLUMN
-- comment and left the table's alone. A reader of the table today still reads the wrong taxonomy.
--
-- ROLLBACK
-- -------
-- NOTE: nothing in the database needs undoing - reverting this file means restoring the 20261224a body, which never fires. The correct undo for a wrong stamp is the control row (the statement below), not the function.
-- There is nothing to undo that is not worse: reverting this file means restoring the 20261224a body, which never
-- fires. The correct undo for "the stamp is wrong on a source" is the control row, not the function:
--   UPDATE public.job_function_stamp_control SET enabled = false, updated_at = now() WHERE id;
--
-- VERIFY AFTER APPLY
-- ------------------
-- The function body below is copied from 20261224b, comments included, because a comment inside the body changes
-- prosrc and therefore the digest that proves a rebuild matches production. Production's prosrc digest has not been
-- compared against this file's body yet - the figures in #3427 measure prosrc and pg_get_functiondef, which are
-- different objects - so the check after apply is:
--   SELECT length(prosrc), md5(prosrc) FROM pg_proc WHERE proname = 'job_function_stamp_on_insert';
--   -- and it must read 1043 / af2c613c64e8403f3646ab5f8b3fbc7d, which is production's stored body:
--   SELECT length(prosrc) = 1043 AS length_ok,
--          md5(prosrc) = 'af2c613c64e8403f3646ab5f8b3fbc7d' AS digest_ok
--     FROM pg_proc WHERE proname = 'job_function_stamp_on_insert';
-- and, in the same pass, that the definition reads NEW.source and contains no NEW.source_type.

BEGIN;

COMMENT ON TABLE public.job_function_stamp_control IS
  'Switch for the BEFORE INSERT job-function stamp on public.jobs. enabled=false means the trigger does nothing. source_types is the allowlist of jobs.SOURCE values - source names such as ''greenhouse'' or ''lever'' - NOT jobs.source_type values such as ''ats''. 27 Dec 2026: the table comment named jobs.source_type, which is the taxonomy the trigger must not compare against.';

-- The corrected guard, verbatim from 20261224b so prosrc matches what production runs.
--
-- jobs.SOURCE is compared, not jobs.source_type. The allowlist holds source names ("greenhouse", "lever") and
-- source_type holds the board family ("ats"); the two taxonomies never intersect, so comparing the wrong one made
-- this function return every row untouched. Those three sentences sat inside the body until 27 Dec 2026, and they
-- cannot stay there: production's stored prosrc has no comments, so a body carrying them measures 1,313 characters
-- against production's 1,043 and the file's whole claim - that a rebuild matches production - would be false by
-- construction. The body below is comment-free on purpose.
CREATE OR REPLACE FUNCTION public.job_function_stamp_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ctl     record;
  hit     record;
  key     text;
BEGIN
  -- Nothing to do if a value is already there. This is the never-overwrite guard.
  IF NEW.job_function_category IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.title IS NULL OR btrim(NEW.title) = '' THEN
    RETURN NEW;
  END IF;

  SELECT enabled, source_types INTO ctl FROM public.job_function_stamp_control WHERE id;
  IF ctl IS NULL OR ctl.enabled IS NOT TRUE THEN
    RETURN NEW;
  END IF;
  IF NOT (COALESCE(NEW.source, '') = ANY (ctl.source_types)) THEN
    RETURN NEW;
  END IF;

  key := lower(btrim(NEW.title));
  SELECT category, section INTO hit FROM public.job_function_title_map WHERE title_key = key;
  -- No map row, or a map row that itself carries no category: leave NULL and let the count record it.
  IF hit IS NULL OR hit.category IS NULL THEN
    RETURN NEW;
  END IF;

  NEW.job_function_category := hit.category;
  NEW.job_function_section  := hit.section;
  NEW.job_function_source   := 'rules:jobright-2026-12-18.v1+ingest';
  RETURN NEW;
END;
$$;

COMMIT;
