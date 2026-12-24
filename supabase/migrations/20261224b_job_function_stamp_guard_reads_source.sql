-- 20261224b_job_function_stamp_guard_reads_source.sql
--
-- Fixes the guard in public.job_function_stamp_on_insert (20261224a). One line was wrong and it made the trigger
-- a no-op on every row.
--
-- The bug, from pg_get_functiondef on production:
--
--   IF NOT (COALESCE(NEW.source_type, '') = ANY (ctl.source_types)) THEN RETURN NEW;
--
-- `NEW.source_type` is 'ats' on an ATS row. The control row held ['greenhouse'], which is a **source name**, not a
-- source type. 'ats' = ANY (['greenhouse']) is false on every row, so the trigger returned every row untouched.
-- Measured: 671 rows inserted between 01:36Z and 02:20Z, zero stamped, in every source - including greenhouse, the
-- one the control row names.
--
-- The direction is decided and is the narrower one: compare `NEW.source` against the control list. The control row
-- holds source names and the intent is a per-source rollout; changing the list to ['ats'] instead would turn the
-- stamp on for every ATS at once, which is the widening step that should be deliberate and later.
--
-- The map is NOT the problem, and that matters for what to expect after this. Of the 671 rows, 280 match
-- job_function_title_map on lower(btrim(title)); restricted to greenhouse, 216 rows and 81 match. Those 81 are the
-- rows this fix unblocks - they would have stamped if the guard had let them through. The rest of the coverage is
-- the 19 Dec backfill, not this trigger.
--
-- Rollout is unchanged: the control row still ships disabled, and enabling it one source at a time is a separate,
-- deliberate step. Nothing stamps until then.
--
-- ROLLBACK
-- -------
-- Reverting this file means restoring the 20261224a body, which is a regression to a trigger that never fires.
-- The correct undo for "the stamp is wrong on a source" is to disable the control row, not to restore this bug:
--   UPDATE public.job_function_stamp_control SET enabled = false, updated_at = now() WHERE id;
--   -- and, to remove the stamp from rows this trigger wrote:
--   -- UPDATE public.jobs SET job_function_category = NULL, job_function_section = NULL, job_function_source = NULL
--   --  WHERE job_function_source = 'rules:jobright-2026-12-18.v1+ingest';
-- The backup table below is additive and needs no undo.
--
-- NOTE: the intended undo for a wrong stamp is a switch, not a schema change - ALTER the control row rather than
-- restoring the function above:
--   -- ALTER public.job_function_stamp_control: set enabled = false (or drop the source from source_types).
--
-- There is deliberately NO delete in this file. A DELETE FROM public.jobs was written here and removed on 24 Dec: the
-- stamp is a value the trigger ADDED, so the undo for it is clearing that value, which the UPDATE above already does,
-- row for row, from the same predicate. Deleting the rows would remove the postings themselves - 20,367 of them by the
-- 24 Dec count - to undo a category stamp, and a rollback note is a statement someone runs. Nothing in this migration
-- may remove a job row.

BEGIN;


-- The guard reads jobs.source. Everything else in the function is unchanged from 20261224a.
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
  -- 24 Dec 2026: jobs.SOURCE, not jobs.source_type. The allowlist holds source names ("greenhouse"), and
  -- source_type holds the board family ("ats"). The two taxonomies never intersect, so comparing the wrong one
  -- made this function return every row untouched.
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

-- Created SECURITY DEFINER in a file that recreates it: revoke the default PUBLIC execute before anything else, so
-- the function is callable only by the role the trigger runs as.
-- 20261224a created this table without enabling row level security. It is a single-row switch read only by the
-- trigger, so no client role has any business reading it; enabled here, in the file that can still be changed.
ALTER TABLE public.job_function_stamp_control ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION public.job_function_stamp_on_insert() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_stamp_on_insert() TO service_role;

COMMENT ON FUNCTION public.job_function_stamp_on_insert() IS
  'Stamps job_function_category/section on INSERT from public.job_function_title_map, keyed lower(btrim(title)). No-op when the row already has a category, when the control row is disabled, when jobs.source is not in the control allowlist, or when the title is not in the map.';

-- The column name says "types" and holds source NAMES, which is how the bug above got written: a reader of the schema
-- sees "types" next to a column full of 'greenhouse'. The name stays. A rename was tried and reverted on 24 Dec: it
-- makes 20261224a unreplayable (a fresh chain applies a, then a later file renames the column, and every test that
-- re-runs a against that database dies on the missing column) and it fails the expand-and-contract discipline. A nicer
-- name is not worth losing the ability to rebuild the database from migrations, so the comment carries the taxonomy
-- instead.
COMMENT ON COLUMN public.job_function_stamp_control.source_types IS
  'Allowlist of jobs.SOURCE values - source names such as ''greenhouse'' or ''lever'' - NOT jobs.source_type values such as ''ats''. 24 Dec 2026: the trigger compared source_type against this list and matched nothing on any row.';

-- The map version that produced a stamped row exists only as the string the trigger writes on success
-- ('rules:jobright-2026-12-18.v1+ingest'). The 24 Dec backup recorded the row but not the map that produced it, so a
-- later rollback could not say which map produced which row. Recorded from here on, before the next backfill.
DO $$
BEGIN
  IF to_regclass('public.job_function_stamp_backup_20261224') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.job_function_stamp_backup_20261224 ADD COLUMN IF NOT EXISTS map_version text';
    EXECUTE $c$COMMENT ON COLUMN public.job_function_stamp_backup_20261224.map_version IS 'The job_function_source string of the map that produced the stamped value, so a rollback can name the map as well as the row. NULL on the 24 Dec batch, which predates this column.'$c$;
  END IF;
END
$$;

COMMIT;
