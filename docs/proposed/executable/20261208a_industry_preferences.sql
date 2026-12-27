-- PROPOSED, NOT APPLIED. Owner runs all production SQL. Industry include/exclude (real companies.category only).
-- PRE-CHECK (read-only, run first):
--   SELECT count(*) FILTER (WHERE c.category IS NOT NULL) AS has_real_category, count(*) AS active_jobs
--   FROM public.jobs j LEFT JOIN public.companies c ON c.id = j.company_id
--   WHERE j.status='active' AND j.is_active=true;
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.user_preferences
  ADD COLUMN IF NOT EXISTS preferred_industries text[],
  ADD COLUMN IF NOT EXISTS excluded_industries text[];

CREATE OR REPLACE FUNCTION public.jobs_matching_industry_filter(p_include text[], p_exclude text[])
RETURNS SETOF public.jobs LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE valid text[] := ARRAY['MNC_BIGTECH','HIGH_PRODUCT_YC','OTHER_STARTUPS','INDIAN_IT_AND_OTHER'];
BEGIN
  IF (p_include IS NOT NULL AND NOT (p_include <@ valid)) OR (p_exclude IS NOT NULL AND NOT (p_exclude <@ valid)) THEN
    RAISE EXCEPTION 'invalid industry list' USING ERRCODE='22023';
  END IF;
  -- Include: only jobs whose linked company has a real category in the list.
  -- Exclude: drops jobs whose company category is in the list; jobs with no company or no category are KEPT.
  RETURN QUERY SELECT j.* FROM public.jobs j
    LEFT JOIN public.companies c ON c.id = j.company_id
    WHERE j.status='active' AND j.is_active=true AND (j.source_type IS NULL OR j.source_type<>'jobspy')
      AND (coalesce(cardinality(p_include),0)=0 OR c.category = ANY(p_include))
      AND (coalesce(cardinality(p_exclude),0)=0 OR c.category IS NULL OR NOT (c.category = ANY(p_exclude)));
END $$;
REVOKE ALL ON FUNCTION public.jobs_matching_industry_filter(text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_industry_filter(text[], text[]) TO service_role;
COMMIT;
-- POST-CHECK: SELECT count(*) FROM public.jobs_matching_industry_filter(ARRAY['MNC_BIGTECH'], ARRAY[]::text[]);
-- Then EXPLAIN a paged call before setting CM_INDUSTRY_FILTER_RPC=1.
-- ROLLBACK (after API flag is off): DROP FUNCTION public.jobs_matching_industry_filter(text[], text[]);
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS preferred_industries, DROP COLUMN IF EXISTS excluded_industries;
