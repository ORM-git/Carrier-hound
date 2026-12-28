-- 20261226d_job_function_filter_limit_bound.sql
--
-- Bounds the row count jobs_matching_job_function_filter can return when a caller omits p_limit, and gives the pill
-- filter its own plan (26 Dec 2026).
--
-- Two defects, one file, because they are the same read:
--
-- 1. No bound. The function declared `p_limit integer DEFAULT NULL` and its body ended `LIMIT COALESCE(p_limit,
--    2147483647)`, so a caller sending only the three filter names - what src/lib/jobs/jobFunctionFilterV3.ts builds -
--    got no limit at all and the read returned the whole active set in posted_at DESC order. That is the 503.
--    101, not 100: page one asks for scanSize + 1 and the extra row is the has-more probe. 10,000 is the ceiling.
--
-- 2. One plan for two shapes. `AND (p_pill IS NULL OR EXISTS (...))` cannot be folded at plan time, so the planner
--    planned for the no-filter case: drive from jobs in date order, test the pill per row. A pill matching 0.3% of the
--    corpus walked tens of thousands of wide rows; a pill with no matches walked the whole active set. `Registered
--    Nurse` returns 0ms as a literal query and cancelled at 15s through the single-arm body.
--
-- The body below is the live definition byte for byte. Signature, argument defaults, grants and `SET search_path TO ''`
--
-- It is a fence, not a rewrite: the same join written plainly is reordered back into the bad shape by the planner,
-- and MATERIALIZED is the one word that stops it because the outer limit stops being visible to the inner plan.
-- are unchanged; the route needs no change. It was applied to production by CREATE OR REPLACE, no drop.
-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone). The function already exists in
-- production, so an undo restores the previous body; this file cannot restore it, and the previous body is the
-- one recorded in the PR that applied this change.
--   -- the previous definition of jobs_matching_job_function_filter (see pg_get_functiondef before this ran)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[], p_pill text[] DEFAULT NULL::text[], p_limit integer DEFAULT NULL::integer, p_offset integer DEFAULT 0, p_after_set boolean DEFAULT false, p_after_posted_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS SETOF jobs
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 -- TWO ARMS, ONE PER PILL SHAPE, AND THE PILL ARM IS A MATERIALIZED CTE. Read this before collapsing them back.
 --
 -- The previous body carried `AND (p_pill IS NULL OR EXISTS (...))`. A bound parameter inside `IS NULL OR` cannot be
 -- folded at plan time, so the planner had to plan for the case where there is no pill filter at all: it drove from
 -- jobs in `posted_at DESC` order and tested the pill once per row. A pill matching 0.3% of the corpus then walked tens
 -- of thousands of wide rows to fill a page, and a pill with no matches walked the whole active set. That is the 503
 -- this function was answering, and no LIMIT can fix it: `Registered Nurse` returns 0ms as a literal query and
 -- cancelled at 15s through the old body.
 --
 -- Two arms fix the guard, because each shape then gets a plan with a constant it can see. The pill arm also needs
 -- MATERIALIZED: written as a plain join, the planner still reorders it to drive from jobs and stop early, because the
 -- outer LIMIT makes the ordered walk look cheap (measured 26 Dec: same query, cost 409,047 for the reordered walk
 -- against the map-first plan once the CTE fences it). The CTE takes the LIMIT away from the inner plan, so the map
 -- drives, and the order and the limit sit outside where they belong.
 --
 -- If you add a third filter, give it its own arm and keep the guards mutually exclusive (`IS NULL` / `IS NOT NULL`).
 -- A parameterised `IS NULL OR` guard will silently take the index away again. Same defect, same fix, as
 -- jobs_matching_job_function_filter_count.
 (SELECT j.*
 FROM public.jobs j
 WHERE j.is_active
 -- \`status = 'active'\` is what makes the ORDER BY below affordable, and it is what every table read on this route
 -- already applies. jobs_active_posted_at_id_idx is PARTIAL on (is_active AND status = 'active'), so without this
 -- predicate the planner cannot use it and the ordered read falls back to walking the whole is_active set in date
 -- order: measured in production 26 Dec, 2,530ms with the predicate absent against 181ms with it present, for the
 -- same 26 rows. It changes no rows today (is_active 732,780 = status='active' 732,780).
 AND j.status = 'active'
 AND p_pill IS NULL
 AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
 AND (p_section IS NULL OR j.job_function_section = ANY (p_section))
 -- The date-order keyset, and nothing else (see the header): rows strictly after the anchor in
 -- \`posted_at DESC NULLS LAST, id DESC\` order.
 AND (
 NOT p_after_set
 OR (
 CASE
 WHEN p_after_posted_at IS NULL
 THEN j.posted_at IS NULL AND j.id < p_after_id
 ELSE j.posted_at IS NULL
 OR j.posted_at < p_after_posted_at
 OR (j.posted_at = p_after_posted_at AND j.id < p_after_id)
 END
 )
 )
 ORDER BY j.posted_at DESC NULLS LAST, j.id DESC
 LIMIT LEAST(GREATEST(COALESCE(p_limit, 101), 0), 10000)
 OFFSET GREATEST(COALESCE(p_offset, 0), 0))
 UNION ALL
 (WITH matched AS MATERIALIZED (
 SELECT j.*
 FROM public.job_function_pill_map p
 JOIN public.jobs j
 ON lower(btrim(j.title)) = p.title_key
 AND j.job_function_category = p.category
 WHERE j.is_active
 AND j.status = 'active'
 AND p_pill IS NOT NULL
 AND p.pill = ANY (p_pill)
 AND (p_category IS NULL OR j.job_function_category = ANY (p_category))
 AND (p_section IS NULL OR j.job_function_section = ANY (p_section))
 AND (
 NOT p_after_set
 OR (
 CASE
 WHEN p_after_posted_at IS NULL
 THEN j.posted_at IS NULL AND j.id < p_after_id
 ELSE j.posted_at IS NULL
 OR j.posted_at < p_after_posted_at
 OR (j.posted_at = p_after_posted_at AND j.id < p_after_id)
 END
 )
 )
 )
 SELECT * FROM matched
 ORDER BY posted_at DESC NULLS LAST, id DESC
 LIMIT LEAST(GREATEST(COALESCE(p_limit, 101), 0), 10000)
 OFFSET GREATEST(COALESCE(p_offset, 0), 0));
$function$;
