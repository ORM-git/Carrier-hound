-- ============================================================================
-- 20261228j_rollback_previous_bodies.sql
--
-- ROLLBACK for 20261228j_facet_functions_null_array_guards.sql and
-- 20261228k_job_function_tags_facet_cover_idx.sql.
--
-- Use it when the post-apply verification fails - specifically when
--   EXPLAIN SELECT * FROM public.job_function_facet_counts(NULL, NULL);
-- still shows a Seq Scan on public.job_function_tags after 20261228k is applied.
--
-- The three bodies below are the PREVIOUS PRODUCTION BODIES, taken from pg_get_functiondef on 2026-12-28 before any
-- change, and reproduced without edits. They are the exact functions that were running. Restoring them puts the
-- database back where it was; it does not make anything faster.
--
-- ORDER: run the two DROP statements in a transaction if your runner wants one. DROP INDEX CONCURRENTLY cannot run
-- inside a transaction block, so run it standalone, after the rest.
-- ============================================================================

BEGIN;

-- 1. The function that did not exist before this patch.
DROP FUNCTION IF EXISTS public.jobs_uncategorized_count();

-- 2. job_function_facet_counts - previous body verbatim.
CREATE OR REPLACE FUNCTION public.job_function_facet_counts(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[])
 RETURNS TABLE(category text, section text, pill text, jobs bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET statement_timeout TO '150s'
AS $function$
  -- Counts distinct JOBS per facet, not tag rows: a job that carries two categories counts once in each, so the
  -- category counts overlap once secondary tags exist and the sheet must not present their sum as the corpus.
  SELECT t.category AS category,
         t.section  AS section,
         t.pill     AS pill,
         count(DISTINCT t.job_id)::bigint AS jobs
  FROM public.job_function_tags t
  JOIN public.jobs j ON j.id = t.job_id
  WHERE j.is_active
    AND (p_category IS NULL OR t.category = ANY (p_category))
    AND (p_section  IS NULL OR t.section  = ANY (p_section))
  GROUP BY 1, 2, 3
  UNION ALL
  -- The uncategorized bucket, unchanged in shape from the single-column version: one row with no category, so a
  -- reader of the snapshot still sees how much of the corpus the classifier could not place.
  SELECT NULL::text, NULL::text, NULL::text, count(*)::bigint
  FROM public.jobs j
  WHERE j.is_active AND j.job_function_category IS NULL
    AND p_category IS NULL AND p_section IS NULL;
$function$;

-- 3. jobs_matching_job_function_filter_count - previous body verbatim.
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

-- 4. jobs_matching_industry_filter - previous body verbatim.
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
BEGIN
  IF (p_include IS NOT NULL AND NOT (p_include <@ valid_industries))
     OR (p_exclude IS NOT NULL AND NOT (p_exclude <@ valid_industries)) THEN
    RAISE EXCEPTION 'invalid industry list' USING ERRCODE = '22023';
  END IF;
  IF (p_type_include IS NOT NULL AND NOT (p_type_include <@ valid_types))
     OR (p_type_exclude IS NOT NULL AND NOT (p_type_exclude <@ valid_types)) THEN
    RAISE EXCEPTION 'invalid company type list' USING ERRCODE = '22023';
  END IF;

  -- Include: only jobs whose company carries a real value in the list.
  -- Exclude: drops jobs whose company value is in the list; a company with no value, or no company at all, is KEPT
  -- (unknown is not a match, and an exclusion must never hide a row we cannot judge).
  RETURN QUERY
    SELECT j.*
    FROM public.jobs j
    LEFT JOIN public.companies c ON c.id = j.company_id
    WHERE j.status = 'active'
      AND j.is_active = true
      AND (j.source_type IS NULL OR j.source_type <> 'jobspy')
      AND (coalesce(cardinality(p_include), 0) = 0 OR c.industry = ANY (p_include))
      AND (coalesce(cardinality(p_exclude), 0) = 0 OR c.industry IS NULL OR NOT (c.industry = ANY (p_exclude)))
      AND (coalesce(cardinality(p_type_include), 0) = 0 OR c.category = ANY (p_type_include))
      AND (coalesce(cardinality(p_type_exclude), 0) = 0 OR c.category IS NULL OR NOT (c.category = ANY (p_type_exclude)));
END $function$;

COMMIT;

-- Run this one standalone, outside the transaction above.
DROP INDEX CONCURRENTLY IF EXISTS public.job_function_tags_facet_cover_idx;
