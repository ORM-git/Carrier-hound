-- 20261224a_job_function_stamp_trigger.sql
--
-- One place that stamps a job's function when a row is written: a BEFORE INSERT trigger on
-- public.jobs. Nothing else writes these columns.
--
-- Why a trigger and not a shared function
-- ---------------------------------------
-- There are two ingest writers, not one: scripts/ingest.ts (TypeScript) and scripts/scraper/engine.py
-- (Python, `_insert_jobs`). A shared TypeScript function cannot cover the Python lane, so the single
-- place has to be the table. The correspondent's rule is "one shared write function if every ingest
-- path goes through it, otherwise a single trigger, never both"; this is the trigger, and there is no
-- second writer to collide with it.
--
-- Measured 24 Dec 2026 before this existed: of the 71,692 active rows created on or after 19 Dec, 0
-- carried a job_function_category. Nothing stamped at ingest, and the empty share of the corpus grew
-- with every fetch.
--
-- The rule is the map, not code
-- -----------------------------
-- The lookup is public.job_function_title_map (434,091 rows, title_key -> category, section), the same
-- table the 18 Dec backfill read. The key is lower(btrim(title)), which is how the map was keyed:
-- verified 24 Dec, 517,405 of 520,220 stamped active rows join on exactly that expression. A title
-- that is not in the map gets nothing. Unmapped titles stay NULL and are counted, by decision: there
-- is no fallback to a board's own job-function field, because that field means something different on
-- every board and a wrong category is shown to a reader as if it were true.
--
-- Never overwrites
-- ----------------
-- The trigger returns NEW untouched when job_function_category is already set, so a value written by
-- the backfill, by an earlier rule set, or by a future writer is not replaced by this pass.
--
-- Rollout
-- -------
-- Off by default: the control row ships disabled. Enable one source type at a time by setting
-- enabled = true and source_types = array['greenhouse'] (then more), so a bad answer is visible on a
-- small population first. `job_function_source` records the vintage on every stamped row:
-- 'rules:jobright-2026-12-18.v1+ingest'.

-- ROLLBACK
-- -------
-- This file is applied in production (24 Dec 2026) and its body is not edited. To undo it, run as one autocommit
-- statement outside the CLI's transaction:
--   -- DROP TRIGGER IF EXISTS trg_job_function_stamp_on_insert ON public.jobs;
--   -- DROP FUNCTION IF EXISTS public.job_function_stamp_on_insert();
--   -- DROP TABLE IF EXISTS public.job_function_stamp_control;
-- Dropping the trigger stops the stamp; rows it already wrote keep their values and are reverted from
-- public.job_function_stamp_backup_20261224, which holds the pre-stamp category for 20,367 rows.
-- NOTE: the safe undo for "the stamp is wrong on one source" is the control row, not a drop:
--   -- ALTER public.job_function_stamp_control: set enabled = false.

BEGIN;

CREATE TABLE IF NOT EXISTS public.job_function_stamp_control (
  id           boolean PRIMARY KEY DEFAULT true,
  enabled      boolean NOT NULL DEFAULT false,
  source_types text[]  NOT NULL DEFAULT ARRAY[]::text[],
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_function_stamp_control_singleton CHECK (id)
);

INSERT INTO public.job_function_stamp_control (id, enabled, source_types)
VALUES (true, false, ARRAY[]::text[])
ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE public.job_function_stamp_control IS
  'Switch for the BEFORE INSERT job-function stamp on public.jobs. enabled=false means the trigger does nothing. source_types is the allowlist of jobs.SOURCE values - source names such as ''greenhouse'' or ''lever'' - NOT jobs.source_type values such as ''ats''. 24 Dec 2026: the trigger compared source_type against this list and matched nothing on any row.';

-- 24 Dec 2026: the body below is production's corrected function, byte for byte - including its comment. It replaces
-- the version this file originally created, which compared jobs.source_type ('ats') against a list of source NAMES
-- ('greenhouse') and therefore returned every row untouched. A rebuild from these files must produce exactly what
-- production runs, so this body is copied rather than rewritten; the note lives out here, not inside the function,
-- because a comment inside the body changes pg_get_functiondef and the md5 that proves the match.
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

COMMENT ON FUNCTION public.job_function_stamp_on_insert() IS
  'Stamps job_function_category/section on INSERT from public.job_function_title_map, keyed lower(btrim(title)). No-op when the row already has a category, when the control row is disabled, when jobs.source is not in the control allowlist, or when the title is not in the map.';

-- Created SECURITY DEFINER: revoke the default PUBLIC execute, so only the role the trigger runs as can call it.
REVOKE ALL ON FUNCTION public.job_function_stamp_on_insert() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_stamp_on_insert() TO service_role;

DROP TRIGGER IF EXISTS trg_job_function_stamp_on_insert ON public.jobs;
CREATE TRIGGER trg_job_function_stamp_on_insert
  BEFORE INSERT ON public.jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.job_function_stamp_on_insert();

COMMIT;
