-- 20261224d_job_function_count_rpc.sql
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
  SELECT count(*)::bigint
  FROM public.jobs j
  WHERE j.is_active
    AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
    AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section))
    AND (
      p_pill IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.job_function_pill_map p
        WHERE p.title_key = lower(btrim(j.title))
          AND p.pill = ANY (p_pill)
          AND p.category = j.job_function_category
      )
    );
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]) IS
  'Coarse result count for the job function flyout. Same relation as jobs_matching_job_function_filter; 900ms statement timeout so a slow count answers nothing instead of a reader waiting.';

REVOKE ALL ON FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_count(text[], text[], text[]) TO service_role;
