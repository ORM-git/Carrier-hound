-- 20261224f_job_function_pill_count.sql
--
-- The one number a PILL pick can honestly show (owner, 24 Dec 2026; the flyout's Confirm count).
--
-- Why a second function instead of the general one. `jobs_matching_job_function_count` (20261224e) was superseded
-- because a CATEGORY count through it took 20,860ms: an aggregate body with SET search_path TO '' cannot be
-- inlined, so it was planned without the parameter values and scanned the same volume for every call. That is a
-- property of the wide predicates - a category is 67,662 rows, Software 91,105.
--
-- That function then stayed in production, unused, until 20261227a_drop_orphan_job_function_count_rpc.sql dropped
-- it. It had no caller after 24 Dec and its 900ms clause never armed.
--
-- A PILL is a different size of question, and it is the only one left that a column predicate cannot answer: the pill
-- lives in `job_function_pill_map` keyed by lower(btrim(title)), so the predicate is a join. Measured on production
-- 24 Dec before the general function was dropped: Backend Engineer 2,385 rows in 0.37s, Clinical Research Associate
-- 168 in 0.35s, the two-pill union 2,553 in 1.01s, "Machine Learning, Deep Learning" 378 in 0.59s.
--
-- The 900ms statement timeout is kept as a backstop, but the bound that protects a reader is the route's own race:
-- a function-level SET cannot arm a timer for the statement it is running inside (measured on production 27 Dec: a
-- call declaring 900ms ran 11,218.8 ms with the caller's timeout at 0), and a count that cannot answer must answer
-- nothing rather than something stale.
--
-- ROLLBACK (manual, in the SQL editor):
--   DROP FUNCTION IF EXISTS public.jobs_matching_job_function_pill_count(text[]);

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_pill_count(
  p_pill text[]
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
    AND j.status = 'active'
    AND p_pill IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.job_function_pill_map p
      WHERE p.title_key = lower(btrim(j.title))
        AND p.pill = ANY (p_pill)
        AND p.category = j.job_function_category
    );
$function$;

COMMENT ON FUNCTION public.jobs_matching_job_function_pill_count(text[]) IS
  'Result count for a job-function PILL pick: the EXISTS join through job_function_pill_map that a column predicate cannot express. Pill-only by design; category and section counts stay on the route''s own column query.';

REVOKE ALL ON FUNCTION public.jobs_matching_job_function_pill_count(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_pill_count(text[]) TO service_role;
