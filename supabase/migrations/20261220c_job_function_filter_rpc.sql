-- 20261220c_job_function_filter_rpc.sql
--
-- The read path for the Jobright job function filter: one relation function for the feed and one counts
-- function for the sheet, both built on public.job_function_pill_map (20261220b) and the job_function
-- columns on public.jobs (20261220a).
--
-- Why a relation function and not a PostgREST filter: the pill lives in job_function_pill_map keyed by
-- lower(btrim(title)), and PostgREST cannot join. This mirrors public.jobs_matching_industry_filter, which
-- the search route already uses as its relation when a filter needs a join (SETOF jobs, STABLE, empty
-- search_path), so the route's existing pagination, cursor and count handling applies unchanged.
--
-- Disambiguation, and why it is inside the function: five pill texts exist under two categories each
-- (Network Engineer, Paralegal, Project/Program Manager, Risk Analyst, Sales Engineer). The join therefore
-- requires p.category = j.job_function_category, which is the JOB's category, never the map's. Measured
-- 20 Dec: 160 of the 273 ambiguous-pill rows carry a map category that differs from the job's, so a join
-- without this predicate would put those pills under the wrong category. A row that fails the predicate
-- gets no pill match, which is the safe direction: it falls back to its section.
--
-- The counts function exists so a pill with no jobs behind it never appears in the sheet, the same rule the
-- category list already follows ("a category with nothing behind it is a dead end").
--
-- ROLLBACK (manual, in the SQL editor):
--   DROP FUNCTION IF EXISTS public.jobs_matching_job_function_filter(text[], text[], text[]);
--   DROP FUNCTION IF EXISTS public.job_function_facet_counts(text[], text[]);
-- Nothing else reads either function until the flag ships, and the flag defaults off.

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter(
  p_category text[] DEFAULT NULL,
  p_section  text[] DEFAULT NULL,
  p_pill     text[] DEFAULT NULL
)
RETURNS SETOF public.jobs
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT j.*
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

COMMENT ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[]) IS
  'Feed relation for the job function filter. Pill matching joins job_function_pill_map on lower(btrim(title)) and disambiguates on the job''s own job_function_category.';

CREATE OR REPLACE FUNCTION public.job_function_facet_counts(
  p_category text[] DEFAULT NULL,
  p_section  text[] DEFAULT NULL
)
RETURNS TABLE (category text, section text, pill text, jobs bigint)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT j.job_function_category AS category,
         j.job_function_section  AS section,
         p.pill                  AS pill,
         count(*)::bigint        AS jobs
  FROM public.jobs j
  LEFT JOIN public.job_function_pill_map p
    ON p.title_key = lower(btrim(j.title))
   AND p.category = j.job_function_category
  WHERE j.is_active
    AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
    AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section))
  GROUP BY 1, 2, 3;
$function$;

COMMENT ON FUNCTION public.job_function_facet_counts(text[], text[]) IS
  'Section and pill counts for the filter sheet, from the same join the feed uses. A null pill row is the section total.';

-- Both are read through PostgREST with the service key, which bypasses RLS on the tables they read. No
-- grants are added for anon or authenticated: the guest feed stays on the old category filter until
-- jobs_public carries the job_function columns.
REVOKE ALL ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.job_function_facet_counts(text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_job_function_filter(text[], text[], text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.job_function_facet_counts(text[], text[]) TO service_role;
