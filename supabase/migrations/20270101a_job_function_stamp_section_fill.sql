-- 20270101a_job_function_stamp_section_fill.sql
-- STATUS: NOT APPLIED. Apply in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20270101a_job_function_stamp_section_fill
--
-- One guard, one branch: a row inserted with a category already set now gets its section when the map
-- agrees with that category.
--
-- THE DEFECT, measured in production on 1 Jan 2027. The body this replaces (20261227k, the last word in
-- the chain) opens with
--     IF NEW.job_function_category IS NOT NULL THEN RETURN NEW; END IF;
-- so a row that arrives carrying a category is never given a section, even when
-- public.job_function_title_map holds one for its title AND for that same category. Nothing else writes
-- the column on INSERT, so the section stays NULL for the life of the row. The map had the answer and
-- the guard threw it away.
--
-- Demonstrated before this file was written, on a temporary table carrying temporary copies of both
-- bodies, so no real row was touched and no production function was altered. Same title
-- ('-home shopping personal shopper', map: Sales / Retail Sales), source greenhouse, control row enabled:
--   old body, category pre-set to Sales   -> category Sales, section NULL, source NULL   (the defect)
--   old body, no category                 -> category Sales, section Retail Sales        (the map works)
--   new body, category pre-set to Sales   -> section Retail Sales, category/source untouched
--   new body, category pre-set Marketing  -> section NULL (a section under another category is a pair
--                                            no filter can match)
--   new body, map row has no section      -> section NULL (no invention)
--   new body, section already set         -> untouched (never overwrite)
-- The second line is the control that isolates the guard: same title, opposite outcome, only the guard
-- differs.
--
-- WHAT IT IS WORTH, and why this is a correctness fix rather than a coverage fix. Four ctid slices
-- (10,000 of the table's 294,005 pages): of 4,441 active rows with a category and no section, 17 (0.4%)
-- are fillable by this rule, ~90% have a map row that itself carries no section, and ~8% are not in the
-- map at all. It unlocks a few hundred rows live and it stops the same defect biting when the map gains
-- sections. It does not move the 47.6% of live rows with no section; that is the map's 206,351
-- sectionless keys and the taxonomy, not this trigger.
--
-- WHAT DOES NOT CHANGE. The trigger name, the timing, the security-definer body, the pinned search_path,
-- the control-row gate, the source allowlist, and the no-category path: a row with no category still
-- takes both columns from the map, including a NULL section when the map has none, so the map's own gap
-- stays visible and countable. job_function_source is not written on the new branch: the category on such
-- a row came from somewhere else, and relabelling its provenance would be a lie in a column that other
-- counts read.
--
-- ROLLBACK
-- -------
-- Re-apply the body from 20261227k_job_function_stamp_guard_supersedes.sql. Nothing here changes data,
-- so there is nothing to restore; rows the new branch fills keep their section.
--
-- VERIFY AFTER APPLY
-- ------------------
-- The body below is what production must run, so prosrc must match it exactly:
--   SELECT length(prosrc), md5(prosrc) FROM pg_proc WHERE proname = 'job_function_stamp_on_insert';
-- Before this file: 1043 / af2c613c64e8403f3646ab5f8b3fbc7d. After it: the figures recorded at the top of
-- the apply note, computed from this file's body. The definition must read NEW.source (never
-- NEW.source_type) and must contain the sectionVerdict branch:
--   SELECT pg_get_functiondef(oid) LIKE '%hit.category = NEW.job_function_category%' AS guard_fixed
--     FROM pg_proc WHERE proname = 'job_function_stamp_on_insert';

BEGIN;

CREATE OR REPLACE FUNCTION public.job_function_stamp_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  ctl     record;
  hit     record;
  key     text;
BEGIN
  -- A row that already carries a section is complete: never overwrite it.
  IF NEW.job_function_section IS NOT NULL THEN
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
  IF hit IS NULL OR hit.category IS NULL THEN
    RETURN NEW;
  END IF;

  -- No category yet: the row takes both from the map, as before. hit.section may be NULL; that is the
  -- map's own gap and it is left visible, not papered over.
  IF NEW.job_function_category IS NULL THEN
    NEW.job_function_category := hit.category;
    NEW.job_function_section  := hit.section;
    NEW.job_function_source   := 'rules:jobright-2026-12-18.v1+ingest';
    RETURN NEW;
  END IF;

  -- Category already set: fill the section only when the map agrees with that category
  -- (sectionVerdict = 'fill' in src/lib/jobs/jobFunctionStamp.ts). Never touch category or source.
  IF hit.section IS NOT NULL AND hit.category = NEW.job_function_category THEN
    NEW.job_function_section := hit.section;
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.job_function_stamp_on_insert() IS
  'Stamps job_function_category/section on INSERT from public.job_function_title_map, keyed lower(btrim(title)). No-op when the control row is disabled, when source is not allowlisted, or when the title is not in the map. A row that already has a section is never overwritten. A row that arrives with a category gets its section when the map agrees with that category (sectionVerdict = fill); category and source are left alone.';

REVOKE ALL ON FUNCTION public.job_function_stamp_on_insert() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_stamp_on_insert() TO service_role;

COMMIT;
