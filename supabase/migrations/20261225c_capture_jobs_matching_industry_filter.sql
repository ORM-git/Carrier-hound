-- 20261225c_capture_jobs_matching_industry_filter.sql
-- Capture of public.jobs_matching_industry_filter exactly as it exists in production on 2026-12-25.
-- It has no migration in the repo. This file makes the repo describe what runs;
-- applying it to production would be a no-op because the function is already there.
-- pg_proc.prosrc md5: 78a8b6bdcd98b70f2442c0d27182581a
-- pg_get_function_identity_arguments: p_include text[], p_exclude text[], p_type_include text[], p_type_exclude text[]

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
END $function$

