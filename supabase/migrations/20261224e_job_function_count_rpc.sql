-- 20261224e_job_function_count_rpc.sql
--
-- One number for the job function flyout's Confirm(N) (owner, 24 Dec 2026: the reference shows a coarse result
-- count on the confirm button and no count on any row).
--
-- Why a function and not a count on the feed route: the feed's count comes back null on the pill relation path, and
-- counting the page in the browser would be a number about 25 rows, not about the filter. This counts the SAME
-- relation the feed reads (public.jobs_matching_job_function_filter, 20261220c): same predicates, same pill join,
-- same category disambiguation - so the number can never argue with the list underneath it.
--
-- The statement timeout lives on the function, not on the caller: a count that cannot answer in under a second is
-- not worth a reader waiting for, and the control shows no number rather than an approximate or stale one.
--
-- ROLLBACK: DROP FUNCTION IF EXISTS public.jobs_matching_job_function_count(text[], text[], text[]);

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_count(
  p_category text[] DEFAULT NULL,
  p_section  text[] DEFAULT NULL,
  p_pill     text[] DEFAULT NULL
)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO ''
SET statement_timeout TO '900ms'
AS $function$
  -- Counted THROUGH the relation, not re-implemented beside it (24 Dec). The first body re-ran the predicates over
  -- jobs joined to job_function_pill_map and disagreed with the list it sits under: 'Business Development' 5988
  -- against the feed's 6028, 'Software/Internet/AI' 118145 against 118450. A second implementation of a filter is a
  -- number that can argue with the list, so this reads the one the feed reads.
  --
  -- The all-null edge: the relation's own fourth branch is `where false`, so the feed returns nothing when no filter
  -- is set, while a plain count over the same arguments would return every active job. Return 0 there so the count
  -- agrees with the list at the edge as well as in the middle.
  SELECT CASE
    WHEN p_category IS NULL AND p_section IS NULL AND p_pill IS NULL THEN 0::bigint
    ELSE (
      SELECT count(DISTINCT j.id)::bigint
      FROM public.jobs_matching_job_function_filter(p_category, p_section, p_pill) j
    )
  END;
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]) IS
  'Coarse result count for the job function flyout. Same relation as jobs_matching_job_function_filter; 900ms statement timeout so a slow count answers nothing instead of a reader waiting.';

REVOKE ALL ON FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]) TO service_role;
