-- 20261227c_job_function_tag_parity.sql
--
-- The invariant behind the category filter, in one call, so drift is a red check instead of a difference a reader
-- notices.
--
-- The decision this serves (27 Dec 2026): public.job_function_tags is the source of truth for a job's taxonomy and
-- public.jobs.job_function_category is a derived rank-1 mirror. Search reads the column because a tag EXISTS costs
-- 76-283 ms against the column's 0.9 ms on the same query, and the feed reads the tags. Two records, one meaning -
-- so the mirror is only trustworthy if something fails loudly when the two disagree. That something did not exist,
-- which is how 25,787 active rows came to carry a category with no tag: the card showed a category the filter could
-- not see, and every surface was individually working.
--
-- The three directions, and what a reader sees when each is non-zero:
--   active_category_without_tag  a job shows a category on its card and is invisible to a category filter.
--   tag_without_category         the filter counts a job whose card shows no category at all.
--   tag_disagrees_with_column    the card and the filter name different categories for the same job.
--
-- Cost and why only the first runs by default: measured 27 Dec on a clean corpus, the first direction is an
-- anti-join on the tag primary key and answers in about 4 s; the other two drive from ~598,000 tag rows and cost tens
-- of seconds. The scheduled pass runs the fast one every cycle and the caller passes p_full => true for the
-- exhaustive pass. A check too expensive to run is a check that stops running, so the cheap direction is the default
-- and the expensive ones are opt-in rather than absent.
--
-- NULL mismatches in the result means that direction was not run on this pass; the caller must not read NULL as zero.
--
-- ROLLBACK
-- -------
--   DROP FUNCTION IF EXISTS public.job_function_tag_parity(boolean);
-- Nothing else refers to it; the tables it reads are unchanged.

BEGIN;

CREATE OR REPLACE FUNCTION public.job_function_tag_parity(p_full boolean DEFAULT false)
RETURNS TABLE(check_name text, mismatches bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_invisible bigint;
  v_orphan    bigint;
  v_disagree  bigint;
BEGIN
  SELECT count(*) INTO v_invisible
  FROM public.jobs j
  WHERE j.is_active
    AND j.job_function_category IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.job_function_tags t WHERE t.job_id = j.id AND t.rank = 1);

  IF p_full THEN
    SELECT count(*) INTO v_orphan
    FROM public.job_function_tags t
    JOIN public.jobs j ON j.id = t.job_id
    WHERE t.rank = 1 AND j.job_function_category IS NULL;

    SELECT count(*) INTO v_disagree
    FROM public.job_function_tags t
    JOIN public.jobs j ON j.id = t.job_id
    WHERE t.rank = 1
      AND (t.category IS DISTINCT FROM j.job_function_category
        OR t.section  IS DISTINCT FROM j.job_function_section);
  ELSE
    v_orphan   := NULL;
    v_disagree := NULL;
  END IF;

  check_name := 'active_category_without_tag'; mismatches := v_invisible; RETURN NEXT;
  check_name := 'tag_without_category';        mismatches := v_orphan;    RETURN NEXT;
  check_name := 'tag_disagrees_with_column';   mismatches := v_disagree;  RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public.job_function_tag_parity(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_function_tag_parity(boolean) TO service_role;

COMMIT;
