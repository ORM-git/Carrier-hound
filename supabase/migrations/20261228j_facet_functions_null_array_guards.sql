-- 20261228j_facet_functions_null_array_guards.sql
--
-- WHY THIS EXISTS
-- A bound parameter inside `(p_x IS NULL OR col = ANY(p_x))` cannot be folded at plan time, so the planner has to
-- plan for the case where there is no filter at all and can use no index. Measured on production 28 Dec 2026,
-- EXPLAIN without ANALYZE, on public.job_function_facet_counts' own body:
--
--   (NULL, NULL)          GroupAggregate cost=127767.08..134550.99
--                         Seq Scan on job_function_tags (599,462 rows) -> Hash Join to 732,220 active jobs -> Sort
--   ('{Engineering}',NULL) GroupAggregate cost=5.29..5.36
--                         Index Scan using job_function_tags_cat_sec_idx -> Nested Loop to jobs_pkey
--
-- Ratio 134,550.99 / 5.36 = 25,103x, from the arguments alone.
--
-- In production the same function runs in six shapes: means of 4.9 ms, 3,156.8 ms, 3,326.2 ms, 11,695.5 ms,
-- 29,716.8 ms and 30,398.0 ms, 165 calls, 2,236.4 s over 107 h of uptime. Worst case 144,005.1 ms against a
-- statement_timeout of 150 s - 4% of headroom. When the cap fires, the filter panel returns an error, not a slow
-- count.
--
-- THE FIX FOLLOWS jobs_matching_job_function_filter, WHICH ALREADY SOLVED THIS ON THIS TABLE. Its body records that
-- it carried `AND (p_pill IS NULL OR EXISTS (...))` and was changed to one arm per argument shape with mutually
-- exclusive guards. Same defect, same fix. Do not reintroduce a parameterised `IS NULL OR` guard in these bodies.
--
-- THREE PARTS:
--   1. a covering index, because aggregating the whole tags table has no index to walk and no code change can fix
--      that - the null shape needs an index, not a rewrite. (Verified: rewriting the join as a semi-join produces
--      the identical plan and identical cost; `jobs` is already on an Index Only Scan, so the join was never the
--      problem. The tags scan and the sort are.)
--   2. the facet aggregate, one arm per argument shape.
--   3. the uncategorized bucket, out of the facet aggregate into its own function: it has no reason to share a plan
--      with a GROUP BY over the tags table, and it is what makes the worst case two corpus scans instead of one.
--
-- STATUS: pending. Not applied. Verification EXPLAINs are in the PR body, not here.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. THE COVERING INDEX IS NOT IN THIS FILE. It is 20261228k_job_function_tags_facet_cover_idx.sql, and it must be
--    applied standalone, in autocommit mode, because CREATE INDEX CONCURRENTLY cannot run inside a transaction block
--    and this file is a transactional migration. 20261216e is the repo's precedent for the standalone form.
--
--    ORDER DOES NOT MATTER FUNCTIONALLY. CREATE OR REPLACE FUNCTION does not depend on an index existing, and the
--    null-argument shape simply becomes fast whenever the index lands. A filename-ordered runner will apply this
--    file first (j before k) and that is fine. The only reason to care about order is the verification below.
--
--    Order the covering index's columns (category, section, pill, job_id) to match the GROUP BY so the aggregate
--    reads in group order: no heap, no hash join, no sort.
--
--    VERIFICATION IS POST-APPLY, AND THAT IS THIS PATCH'S OWN RISK. The null-argument shape cannot be verified until
--    the index exists, so the half that motivated the patch ships unverified. Verify after applying, with EXPLAIN
--    (no ANALYZE):
--      SELECT * FROM public.job_function_facet_counts(NULL, NULL);   -- expect Index Only Scan on job_function_tags
--    If it still seq-scans job_function_tags, ROLL BACK with 20261228j_rollback_previous_bodies.sql, which restores
--    the three previous function bodies verbatim and drops the new one and the index.
-- ---------------------------------------------------------------------------------------------------------------

-- ---------------------------------------------------------------------------------------------------------------
-- 2. The uncategorized bucket, on its own.
--    Previously the second arm of job_function_facet_counts, gated on both parameters being null - which is exactly
--    the shape that already seq-scans the tags table, so the worst case carried two corpus scans.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.jobs_uncategorized_count()
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  -- How much of the corpus the classifier could not place. One number, one scan of the active set, and it no longer
  -- shares a plan with the facet aggregate above.
  SELECT count(*)::bigint
  FROM public.jobs j
  WHERE j.is_active
    AND j.job_function_category IS NULL;
$function$;

COMMENT ON FUNCTION public.jobs_uncategorized_count() IS
  'Count of active jobs with no job_function_category. Split out of job_function_facet_counts 2026-12-28: the arm ran only when both facet parameters were null, which is the shape that already seq-scans job_function_tags, so the worst case carried two corpus scans.';

-- ---------------------------------------------------------------------------------------------------------------
-- 3. job_function_facet_counts, one arm per argument shape.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.job_function_facet_counts(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[])
RETURNS TABLE(category text, section text, pill text, jobs bigint)
LANGUAGE sql
STABLE
SET search_path TO ''
SET statement_timeout TO '150s'
AS $function$
 -- FOUR ARMS, ONE PER ARGUMENT SHAPE. Read this before collapsing them back.
 --
 -- The previous body carried `AND (p_category IS NULL OR t.category = ANY (p_category))` and the same for p_section.
 -- A bound parameter inside `IS NULL OR` cannot be folded at plan time, so the planner planned for "no filter" in
 -- every call: it seq-scanned job_function_tags (599,462 rows), hash-joined 732,220 active jobs, sorted, and only
 -- then aggregated. Measured 28 Dec: cost 134,550.99 for (NULL, NULL) against 5.36 for ('{Engineering}', NULL) -
 -- 25,103x from the arguments alone. That is the 144,005 ms worst case against the 150 s cap.
 --
 -- Each arm below carries a mutually exclusive guard, so each shape gets a plan with a condition it can use. The
 -- all-null arm is the only one that scans the whole table, and it now reads the covering index
 -- job_function_tags_facet_cover_idx in (category, section, pill, job_id) order - no heap, no hash join, no sort.
 --
 -- If you add a third filter, give it its own set of arms and keep the guards mutually exclusive (`IS NULL` /
 -- `IS NOT NULL`). A parameterised `IS NULL OR` guard silently takes the index away again. Same defect, same fix,
 -- as jobs_matching_job_function_filter and jobs_matching_job_function_filter_count.
 --
 -- The uncategorized bucket that used to be the second arm of this function is now public.jobs_uncategorized_count().
 (SELECT t.category, t.section, t.pill, count(DISTINCT t.job_id)::bigint
  FROM public.job_function_tags t
  JOIN public.jobs j ON j.id = t.job_id
  WHERE j.is_active
    AND p_category IS NOT NULL
    AND p_section  IS NOT NULL
    AND t.category = ANY (p_category)
    AND t.section  = ANY (p_section)
  GROUP BY 1, 2, 3)
 UNION ALL
 (SELECT t.category, t.section, t.pill, count(DISTINCT t.job_id)::bigint
  FROM public.job_function_tags t
  JOIN public.jobs j ON j.id = t.job_id
  WHERE j.is_active
    AND p_category IS NOT NULL
    AND p_section  IS NULL
    AND t.category = ANY (p_category)
  GROUP BY 1, 2, 3)
 UNION ALL
 (SELECT t.category, t.section, t.pill, count(DISTINCT t.job_id)::bigint
  FROM public.job_function_tags t
  JOIN public.jobs j ON j.id = t.job_id
  WHERE j.is_active
    AND p_category IS NULL
    AND p_section  IS NOT NULL
    AND t.section  = ANY (p_section)
  GROUP BY 1, 2, 3)
 UNION ALL
 (SELECT t.category, t.section, t.pill, count(DISTINCT t.job_id)::bigint
  FROM public.job_function_tags t
  JOIN public.jobs j ON j.id = t.job_id
  WHERE j.is_active
    AND p_category IS NULL
    AND p_section  IS NULL
  GROUP BY 1, 2, 3);
$function$;

COMMENT ON FUNCTION public.job_function_facet_counts(text[], text[]) IS
  'Facet counts over active jobs, one arm per argument shape (2026-12-28). A parameterised IS NULL OR guard made every call plan for "no filter": cost 134,550.99 for (NULL,NULL) against 5.36 for a single category, 25,103x, and a 144,005 ms worst case against the 150 s cap. Do not collapse the arms.';

-- ---------------------------------------------------------------------------------------------------------------
-- 4. jobs_matching_job_function_filter_count: split the remaining arm.
--    This function already dispatches on argument shape with CASE. Only its p_pill IS NOT NULL arm still carried
--    `(p_category IS NULL OR ...)` and `(p_section IS NULL OR ...)`, so only that arm changes.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter_count(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[], p_pill text[] DEFAULT NULL::text[])
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
 -- The pill arm used to carry `AND (p_category IS NULL OR j.job_function_category = ANY (p_category))` and the same
 -- for p_section, so a pill count with no category filter planned for "no filter" on both. It is now four arms with
 -- mutually exclusive guards. The non-pill arms were already shape-dispatched and are unchanged.
 SELECT CASE
   WHEN p_pill IS NOT NULL AND p_category IS NOT NULL AND p_section IS NOT NULL THEN
     (SELECT count(DISTINCT j.id)
      FROM public.job_function_pill_map t
      JOIN public.jobs j
        ON lower(btrim(j.title)) = t.title_key
       AND j.job_function_category = t.category
      WHERE j.is_active
        AND j.status = 'active'
        AND t.pill = ANY (p_pill)
        AND j.job_function_category = ANY (p_category)
        AND j.job_function_section  = ANY (p_section))
   WHEN p_pill IS NOT NULL AND p_category IS NOT NULL THEN
     (SELECT count(DISTINCT j.id)
      FROM public.job_function_pill_map t
      JOIN public.jobs j
        ON lower(btrim(j.title)) = t.title_key
       AND j.job_function_category = t.category
      WHERE j.is_active
        AND j.status = 'active'
        AND t.pill = ANY (p_pill)
        AND j.job_function_category = ANY (p_category))
   WHEN p_pill IS NOT NULL AND p_section IS NOT NULL THEN
     (SELECT count(DISTINCT j.id)
      FROM public.job_function_pill_map t
      JOIN public.jobs j
        ON lower(btrim(j.title)) = t.title_key
       AND j.job_function_category = t.category
      WHERE j.is_active
        AND j.status = 'active'
        AND t.pill = ANY (p_pill)
        AND j.job_function_section = ANY (p_section))
   WHEN p_pill IS NOT NULL THEN
     (SELECT count(DISTINCT j.id)
      FROM public.job_function_pill_map t
      JOIN public.jobs j
        ON lower(btrim(j.title)) = t.title_key
       AND j.job_function_category = t.category
      WHERE j.is_active
        AND j.status = 'active'
        AND t.pill = ANY (p_pill))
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

-- ---------------------------------------------------------------------------------------------------------------
-- 5. jobs_matching_industry_filter: the cardinality spelling of the same defect.
--    Four independent optional filters would need sixteen arms to do this by hand, so the WHERE clause is assembled
--    from the filters that are actually present and executed once. Each shape then gets its own plan, which is the
--    whole point; the shape of the SQL is the only thing that varies.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.jobs_matching_industry_filter(p_include text[], p_exclude text[], p_type_include text[] DEFAULT NULL::text[], p_type_exclude text[] DEFAULT NULL::text[])
RETURNS SETOF jobs
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
  valid_industries text[] := ARRAY[
    'cybersecurity','ai-ml','pharma-biotech','healthcare','banking-fintech','semiconductors','telecom',
    'chemical-materials','automotive-ev','energy-utilities','logistics','manufacturing','retail-ecommerce',
    'food-agri','travel-hospitality','real-estate-construction','media-entertainment','education-edtech',
    'hr-recruiting','legal-professional','government-nonprofit','it-services','software-saas'
  ];
  valid_types text[] := ARRAY['MNC_BIGTECH','HIGH_PRODUCT_YC','OTHER_STARTUPS','INDIAN_IT_AND_OTHER'];
  v_sql text;
BEGIN
  IF (p_include IS NOT NULL AND NOT (p_include <@ valid_industries))
     OR (p_exclude IS NOT NULL AND NOT (p_exclude <@ valid_industries)) THEN
    RAISE EXCEPTION 'invalid industry list' USING ERRCODE = '22023';
  END IF;
  IF (p_type_include IS NOT NULL AND NOT (p_type_include <@ valid_types))
     OR (p_type_exclude IS NOT NULL AND NOT (p_type_exclude <@ valid_types)) THEN
    RAISE EXCEPTION 'invalid company type list' USING ERRCODE = '22023';
  END IF;

  -- THE PREVIOUS BODY carried
  --   AND (coalesce(cardinality(p_include), 0) = 0 OR c.industry = ANY (p_include))
  -- and three more like it. Same defect as job_function_facet_counts: a bound parameter inside a guard the planner
  -- cannot fold, so every call planned for "no filter" and the LEFT JOIN was planned as if unfiltered. The clause is
  -- now assembled from the filters actually supplied, so each shape gets a plan that can use an index.
  --
  -- Include: only jobs whose company carries a real value in the list.
  -- Exclude: drops jobs whose company value is in the list; a company with no value, or no company at all, is KEPT
  -- (unknown is not a match, and an exclusion must never hide a row we cannot judge).
  v_sql := 'SELECT j.* FROM public.jobs j LEFT JOIN public.companies c ON c.id = j.company_id'
        || ' WHERE j.status = ''active'' AND j.is_active = true'
        || ' AND (j.source_type IS NULL OR j.source_type <> ''jobspy'')';

  IF p_include IS NOT NULL AND cardinality(p_include) > 0 THEN
    v_sql := v_sql || ' AND c.industry = ANY ($1)';
  END IF;
  IF p_exclude IS NOT NULL AND cardinality(p_exclude) > 0 THEN
    v_sql := v_sql || ' AND (c.industry IS NULL OR NOT (c.industry = ANY ($2)))';
  END IF;
  IF p_type_include IS NOT NULL AND cardinality(p_type_include) > 0 THEN
    v_sql := v_sql || ' AND c.category = ANY ($3)';
  END IF;
  IF p_type_exclude IS NOT NULL AND cardinality(p_type_exclude) > 0 THEN
    v_sql := v_sql || ' AND (c.category IS NULL OR NOT (c.category = ANY ($4)))';
  END IF;

  RETURN QUERY EXECUTE v_sql USING p_include, p_exclude, p_type_include, p_type_exclude;
END $function$;

COMMENT ON FUNCTION public.jobs_matching_industry_filter(text[], text[], text[], text[]) IS
  'Industry and company-type filter over active jobs. WHERE clause assembled per call (2026-12-28) because a parameterised coalesce(cardinality(p),0)=0 OR ... guard cannot be folded at plan time and made every call plan as unfiltered.';
-- ============================================================================
-- GRANTS
-- ============================================================================
-- These bodies are reachable from the anon/authenticated roles through the
-- server routes only; the client never calls them directly. Revoke the
-- default PUBLIC execute and grant service_role, same as every other
-- function in this directory.
revoke all on function public.jobs_uncategorized_count() from public, anon, authenticated;
grant execute on function public.jobs_uncategorized_count() to service_role;

revoke all on function public.jobs_matching_job_function_filter_count(text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.jobs_matching_job_function_filter_count(text[], text[], text[]) to service_role;

revoke all on function public.jobs_matching_industry_filter(text[], text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.jobs_matching_industry_filter(text[], text[], text[], text[]) to service_role;

-- ============================================================================
-- ROLLBACK
-- -------
-- UNDO: supabase/scripts/20261228j_rollback_previous_bodies.sql restores the
--   three previous production bodies captured with pg_get_functiondef, and
--   drops the helper function. NOTE: that file is deliberately NOT a
--   migration - it lives in supabase/scripts/, has no timestamp-prefixed
--   .sql name under supabase/migrations/, and the runner will never execute
--   it. Running it by hand is the whole undo for this file.
-- ============================================================================
