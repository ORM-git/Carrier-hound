-- 20261226c_job_function_filter_count_branches.sql
--
-- Gives jobs_matching_job_function_filter_count one branch per filter shape, and counts from the pill map outward
-- instead of walking jobs (26 Dec 2026).
--
-- Why branches: the previous body was one query with `(p_category IS NULL OR ...)`, `(p_section IS NULL OR ...)` and
-- `(p_pill IS NULL OR EXISTS (...))`. A bound parameter inside `IS NULL OR` cannot be folded at plan time, so the
-- planner had to plan for the no-filter case on every call and never took the index a filtered call should take. One
-- CASE arm per shape gives each call a plan with a constant it can see. This is the same defect, and the same fix, as
-- jobs_matching_job_function_filter next door - and the same fence argument applies there: it is a fence, not a
-- rewrite. If you add a filter, add an arm.
--
-- Why the map: counting from `jobs` outward means the planner starts at the active set (732,885 rows on 26 Dec) and
-- tests the pill per row. `job_function_pill_map` is keyed by title_key and holds 1,623 rows for a pill like
-- `Backend Engineer`, so counting from the map outward and joining jobs by
-- `lower(btrim(j.title)) = t.title_key AND j.job_function_category = t.category` touches thousands instead of hundreds
-- of thousands. Measured 26 Dec on the live function, calls=1 each: no filter 1,092.59ms (n=732,885), pill 62.99ms
-- (n=2,284), section 2,513.19ms (n=25,551).
--
-- The no-filter arm still walks the active set - an exact count of active jobs has nothing smaller to count - and
-- 1,092.59ms is that floor, not a regression: it is a Parallel Index Only Scan on idx_jobs_active_created_at, 8x under
-- the 15s ceiling that was cancelling this call.
--
-- The body below is the live definition byte for byte. Same signature, same return type, same grants, same
-- `SET search_path TO ''`. Applied to production by CREATE OR REPLACE, no drop.
-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone). The function already exists in
-- production, so an undo restores the previous body; this file cannot restore it, and the previous body is the
-- one recorded in the PR that applied this change.
--   -- the previous definition of jobs_matching_job_function_filter_count (see pg_get_functiondef before this ran)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter_count(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[], p_pill text[] DEFAULT NULL::text[])
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT CASE
   WHEN p_pill IS NOT NULL THEN
     (SELECT count(DISTINCT j.id)
      FROM public.job_function_pill_map t
      JOIN public.jobs j
        ON lower(btrim(j.title)) = t.title_key
       AND j.job_function_category = t.category
      WHERE j.is_active
        AND j.status = 'active'
        AND t.pill = ANY (p_pill)
        AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
        AND (p_section  IS NULL OR j.job_function_section  = ANY (p_section)))
   WHEN p_category IS NOT NULL AND p_section IS NOT NULL THEN
     (SELECT count(*)
      FROM public.jobs j
      WHERE j.is_active
        AND j.status = 'active'
        AND j.job_function_category = ANY (p_category)
        AND j.job_function_section  = ANY (p_section))
   WHEN p_category IS NOT NULL THEN
     (SELECT count(*)
      FROM public.jobs j
      WHERE j.is_active
        AND j.status = 'active'
        AND j.job_function_category = ANY (p_category))
   WHEN p_section IS NOT NULL THEN
     (SELECT count(*)
      FROM public.jobs j
      WHERE j.is_active
        AND j.status = 'active'
        AND j.job_function_section = ANY (p_section))
   ELSE
     (SELECT count(*)
      FROM public.jobs j
      WHERE j.is_active
        AND j.status = 'active')
 END;
$function$;

-- The grants the live function carries, so a rebuild from this repo does not hand out an execute grant production does
-- not have. A function created without a revoke keeps the default PUBLIC EXECUTE; production's acl is
-- `postgres=X/postgres service_role=X/postgres`. Owner, 26 Dec 2026.
revoke all on function public.jobs_matching_job_function_filter_count(text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.jobs_matching_job_function_filter_count(text[], text[], text[]) to service_role;
