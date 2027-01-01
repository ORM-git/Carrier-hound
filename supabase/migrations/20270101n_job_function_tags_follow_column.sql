-- ============================================================================
-- Migration: 20270101n_job_function_tags_follow_column.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20270101n_job_function_tags_follow_column
-- Then repair the rows that already disagree, once:
--   npx tsx scripts/backfill-job-function-tags.ts            (counts them)
--   npx tsx scripts/backfill-job-function-tags.ts --apply    (fixes them)
--
-- The tag table says what the category column says, and goes on saying it (row 384).
--
-- WHY. The job list filters on jobs.job_function_category and _section. The counts beside each choice in the filter sheet
-- come from public.job_function_tags. Only an INSERT writes a tag (20261224f), so every later change to a job's category
-- left its tag behind: 28,538 rows when this was reported. The sheet then promises a number the list does not show.
--
-- WHAT THIS IS. The one-writer shape of 20261229g, for the first function of a job only:
--   1. job_function_tag_wanted(ids)   what the rank-1 tag of these jobs should say
--   2. job_function_tags_sync(ids)    makes it so, and writes nothing where it already is so
--   3. trg_job_function_tag_follows_column   calls it when a job's category, section or title changes
--   4. job_function_tags_drift(..) and job_function_tags_backfill_batch(..)   count and repair, a batch at a time
--
-- WHAT PRODUCTION HAS, read there on 1 Jan 2027. 20261229g was never applied: neither its phrase table nor its
-- job_function_words() exists. Nothing in this file needs either.
--
-- WHAT IT LEAVES OUT OF 20261229g, and why.
--   * Its phrases. There, a job whose title is not in job_function_pill_map takes a pill from the words of its title.
--     The list finds a pill through job_function_pill_map and nothing else (20261226d), so each of those would add to a
--     count and never appear in the list: the same fault, one level down. Here the pill is the list's own rule.
--   * Second functions, their two columns and six indexes. Nothing reads them yet.
--   * Its job_function_facet_counts. 20261230d replaced that function, and running the older one would undo it.
--
-- WHICH FILES GO WITH IT. It takes the place of 20261227u and of 20261229g's writer. Do not apply either after it. On a database
-- built from every file here, both came first, so this file drops their triggers and replaces the functions of the same
-- name. What is left is what production will have.
--
-- COST. One primary-key read and at most one write per changed job. An update that leaves the three values alone, which
-- is nearly all of them, does not fire the trigger. CREATE TRIGGER takes a short lock on public.jobs, so lock_timeout
-- makes it give up rather than queue behind a long read. If it does, run it again.
--
-- ONE STATEMENT AT A TIME. Where the SQL surface takes one statement per request and no transaction, leave out BEGIN, SET
-- LOCAL and COMMIT and send the rest in order. Every statement can be run again, and until CREATE TRIGGER runs, which is
-- after every function it needs, no write behaves differently.
--
-- ROLLBACK
--   DROP TRIGGER IF EXISTS trg_job_function_tag_follows_column ON public.jobs;
--   DROP FUNCTION IF EXISTS public.job_function_tags_follow_job();
--   DROP FUNCTION IF EXISTS public.job_function_tags_backfill_batch(uuid, integer);
--   DROP FUNCTION IF EXISTS public.job_function_tags_drift(uuid, integer);
--   DROP FUNCTION IF EXISTS public.job_function_tags_sync(uuid[]);
--   DROP FUNCTION IF EXISTS public.job_function_tag_wanted(uuid[]);
-- Tags already repaired stay repaired. No row of public.jobs is touched by this file or by the repair.
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1. What the first tag of these jobs should say. A job with no category has none, so it returns no row.
CREATE OR REPLACE FUNCTION public.job_function_tag_wanted(p_job_ids uuid[])
RETURNS TABLE(job_id uuid, category text, section text, pill text, source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
  SELECT j.id, j.job_function_category, j.job_function_section, p.pill, j.job_function_source
  FROM public.jobs j
  -- The list's own test for a pill (20261226d): the title as the map keys it, under the job's own category.
  LEFT JOIN public.job_function_pill_map p
    ON p.title_key = lower(btrim(j.title)) AND p.category = j.job_function_category
  WHERE j.id = ANY (p_job_ids) AND j.job_function_category IS NOT NULL;
$function$;
REVOKE ALL ON FUNCTION public.job_function_tag_wanted(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tag_wanted(uuid[]) TO service_role;

-- 2. The writer. It compares first, so a second run over the same jobs writes nothing.
CREATE OR REPLACE FUNCTION public.job_function_tags_sync(p_job_ids uuid[])
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_deleted integer;
  v_written integer;
BEGIN
  -- The category was cleared: the tag must not outlive it. Ranks 2 and up are not this file's to touch.
  DELETE FROM public.job_function_tags t
  USING public.jobs j
  WHERE t.job_id = ANY (p_job_ids) AND t.rank = 1 AND j.id = t.job_id AND j.job_function_category IS NULL;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  INSERT INTO public.job_function_tags AS t (job_id, rank, category, section, pill, source)
  SELECT w.job_id, 1, w.category, w.section, w.pill, w.source FROM public.job_function_tag_wanted(p_job_ids) w
  ON CONFLICT (job_id, rank) DO UPDATE
    -- `rule` names the title-map rule that chose the pair, so it goes when the pair does.
    SET rule = CASE WHEN (t.category, t.section) IS NOT DISTINCT FROM (excluded.category, excluded.section) THEN t.rule END,
        category = excluded.category, section = excluded.section, pill = excluded.pill, source = excluded.source
    WHERE (t.category, t.section, t.pill) IS DISTINCT FROM (excluded.category, excluded.section, excluded.pill);
  GET DIAGNOSTICS v_written = ROW_COUNT;
  RETURN v_deleted + v_written;
END;
$function$;
REVOKE ALL ON FUNCTION public.job_function_tags_sync(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tags_sync(uuid[]) TO service_role;
COMMENT ON FUNCTION public.job_function_tags_sync(uuid[]) IS
  'Makes the rank-1 job_function_tags row of these jobs say what jobs.job_function_category, _section and the pill map say. Returns the rows changed; 0 means they were already right.';

-- 3. The update path. The insert path (trg_job_function_tag_on_insert, 20261224f) already writes the same four values.
CREATE OR REPLACE FUNCTION public.job_function_tags_follow_job()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
BEGIN
  PERFORM public.job_function_tags_sync(ARRAY[NEW.id]);
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.job_function_tags_follow_job() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tags_follow_job() TO service_role;

DROP TRIGGER IF EXISTS trg_job_function_tag_on_update ON public.jobs;    -- 20261227u
DROP TRIGGER IF EXISTS trg_job_function_tags_follow_job ON public.jobs;  -- 20261229g
DROP TRIGGER IF EXISTS trg_job_function_tag_follows_column ON public.jobs;
CREATE TRIGGER trg_job_function_tag_follows_column
AFTER UPDATE OF job_function_category, job_function_section, title ON public.jobs
FOR EACH ROW
WHEN ((new.job_function_category IS NOT NULL OR old.job_function_category IS NOT NULL)
  AND (new.job_function_category, new.job_function_section, new.title)
      IS DISTINCT FROM (old.job_function_category, old.job_function_section, old.title))
EXECUTE FUNCTION public.job_function_tags_follow_job();

-- 4. Count and repair, the next p_limit jobs by id. last_id is null when there is nothing left.
CREATE OR REPLACE FUNCTION public.job_function_tags_drift(p_after uuid, p_limit integer)
RETURNS TABLE(last_id uuid, jobs_read integer, missing integer, different integer, left_over integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT array_agg(b.id ORDER BY b.id) INTO v_ids
  FROM (SELECT j.id FROM public.jobs j WHERE p_after IS NULL OR j.id > p_after ORDER BY j.id LIMIT p_limit) b;
  RETURN QUERY
  SELECT v_ids[cardinality(v_ids)], COALESCE(cardinality(v_ids), 0),
         (count(*) FILTER (WHERE t.job_id IS NULL))::integer,
         (count(*) FILTER (WHERE t.job_id IS NOT NULL AND w.job_id IS NOT NULL))::integer,
         (count(*) FILTER (WHERE w.job_id IS NULL))::integer
  FROM public.job_function_tag_wanted(v_ids) w
  FULL JOIN (SELECT g.* FROM public.job_function_tags g WHERE g.job_id = ANY (v_ids) AND g.rank = 1) t ON t.job_id = w.job_id
  WHERE t.job_id IS NULL OR w.job_id IS NULL OR (t.category, t.section, t.pill) IS DISTINCT FROM (w.category, w.section, w.pill);
END;
$function$;
REVOKE ALL ON FUNCTION public.job_function_tags_drift(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tags_drift(uuid, integer) TO service_role;

-- Same name and answer as in 20261229g, so the repair script works with either file.
CREATE OR REPLACE FUNCTION public.job_function_tags_backfill_batch(p_after uuid, p_limit integer)
RETURNS TABLE(last_id uuid, jobs_read integer, rows_written integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT array_agg(b.id ORDER BY b.id) INTO v_ids
  FROM (SELECT j.id FROM public.jobs j WHERE p_after IS NULL OR j.id > p_after ORDER BY j.id LIMIT p_limit) b;
  RETURN QUERY SELECT v_ids[cardinality(v_ids)], COALESCE(cardinality(v_ids), 0),
    CASE WHEN v_ids IS NULL THEN 0 ELSE public.job_function_tags_sync(v_ids) END;
END;
$function$;
REVOKE ALL ON FUNCTION public.job_function_tags_backfill_batch(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tags_backfill_batch(uuid, integer) TO service_role;

COMMIT;
