-- APPLIED to production 2026-12-14 (one transaction, additive parts only; the company backfill has NOT run).
-- Originally drafted as a proposed file for the owner to run; the standing instruction on 13-14 Dec was that the
-- agent runs the SQL, which is how it was applied. This header said "PROPOSED, NOT APPLIED" until 14 Dec.
-- 20261214a_company_industry.sql - the industry axis: companies.industry (23 sectors), the two preference column
-- pairs, and the one RPC that filters the feed by sector and by company type.
--
-- What this adds and why
--   * companies.industry: one sector per company, from the closed list in src/lib/companies/industryTaxonomy.ts.
--     The classifier (scripts/backfill-company-industry.ts) writes it; the CHECK below is what makes the list
--     closed, so a value that is not in that file cannot reach the table.
--   * companies.industry_source / _confidence / _matched_term / _updated_at: the audit trail. A wrong label has to
--     be traceable to the word that produced it, or the only way to argue with it is to re-run the classifier.
--   * user_preferences.preferred_industries / excluded_industries: the sector ids the Industry filter saves.
--     These column names were drafted on 2026-12-08 for the four-bucket company type; that draft was never applied
--     (the column is absent from the generated schema), so this file claims the names for the axis they describe
--     and gives the four buckets their own columns below.
--   * user_preferences.preferred_company_types / excluded_company_types: the four-bucket employer type
--     (companies.category), which is what the UI used to print under the word "Industry".
--   * jobs_matching_industry_filter(p_include, p_exclude, p_type_include, p_type_exclude): ONE function for both
--     axes. Two relation RPCs cannot be combined in one PostgREST query, so a second function for company type
--     would have forced a 503 whenever a reader set both.
--
-- No jobs.industry column. The feed joins companies for the card already (name, logo_url, category, domain), so the
-- sector arrives with the row it belongs to; a denormalised copy would need a trigger to stay correct every time a
-- company is re-classified, and a one-shot UPDATE over ~690k active rows on a 3.9 GB table that has been CPU-bound
-- for a week. Read-time join, no job write.
--
-- PRE-CHECK (read-only, run first and keep the numbers):
--   SELECT count(*) AS companies_total,
--          count(*) FILTER (WHERE last_job_count > 0) AS companies_with_jobs,
--          count(*) FILTER (WHERE industry IS NOT NULL) AS companies_classified   -- errors on the first run: expected
--   FROM public.companies;
--   SELECT count(*) AS active_jobs FROM public.jobs WHERE status = 'active' AND is_active = true;
--   SELECT to_regclass('public.companies') IS NOT NULL AS companies_exists,
--          EXISTS (SELECT 1 FROM information_schema.columns
--                  WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'industry') AS industry_exists;

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. The company sector.
ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS industry text,
  ADD COLUMN IF NOT EXISTS industry_source text,
  ADD COLUMN IF NOT EXISTS industry_confidence text,
  ADD COLUMN IF NOT EXISTS industry_matched_term text,
  ADD COLUMN IF NOT EXISTS industry_updated_at timestamptz;

-- The closed list. Kept in step with src/lib/companies/industryTaxonomy.ts by hand: if they disagree, the insert
-- fails loudly instead of storing a sector the app cannot label.
ALTER TABLE public.companies
  DROP CONSTRAINT IF EXISTS companies_industry_check;
ALTER TABLE public.companies
  ADD CONSTRAINT companies_industry_check CHECK (
    industry IS NULL OR industry IN (
      'cybersecurity', 'ai-ml', 'pharma-biotech', 'healthcare', 'banking-fintech', 'semiconductors',
      'telecom', 'chemical-materials', 'automotive-ev', 'energy-utilities', 'logistics', 'manufacturing',
      'retail-ecommerce', 'food-agri', 'travel-hospitality', 'real-estate-construction',
      'media-entertainment', 'education-edtech', 'hr-recruiting', 'legal-professional',
      'government-nonprofit', 'it-services', 'software-saas'
    )
  ) NOT VALID;

ALTER TABLE public.companies
  DROP CONSTRAINT IF EXISTS companies_industry_source_check;
ALTER TABLE public.companies
  ADD CONSTRAINT companies_industry_source_check CHECK (
    industry_source IS NULL OR industry_source IN ('rules', 'manual')
  ) NOT VALID;

ALTER TABLE public.companies
  DROP CONSTRAINT IF EXISTS companies_industry_confidence_check;
ALTER TABLE public.companies
  ADD CONSTRAINT companies_industry_confidence_check CHECK (
    industry_confidence IS NULL OR industry_confidence IN ('high', 'medium')
  ) NOT VALID;

-- Partial index: the filter and the card only ever ask for classified companies, and a third of the table will be
-- NULL for now. CONCURRENTLY is not used because this runs inside one transaction the owner reviews; at ~24k
-- companies the build is milliseconds.
CREATE INDEX IF NOT EXISTS companies_industry_idx
  ON public.companies (industry)
  WHERE industry IS NOT NULL;

-- 2. The saved filters, both axes.
ALTER TABLE public.user_preferences
  ADD COLUMN IF NOT EXISTS preferred_industries text[],
  ADD COLUMN IF NOT EXISTS excluded_industries text[],
  ADD COLUMN IF NOT EXISTS preferred_company_types text[],
  ADD COLUMN IF NOT EXISTS excluded_company_types text[];

-- 3. One predicate for both axes. SECURITY INVOKER: the caller's own privileges apply, and it is granted to
-- service_role only, exactly like jobs_without_excluded_skills.
DROP FUNCTION IF EXISTS public.jobs_matching_industry_filter(text[], text[]);

CREATE OR REPLACE FUNCTION public.jobs_matching_industry_filter(
  p_include text[],
  p_exclude text[],
  p_type_include text[] DEFAULT NULL,
  p_type_exclude text[] DEFAULT NULL
)
RETURNS SETOF public.jobs
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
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
END $$;

REVOKE ALL ON FUNCTION public.jobs_matching_industry_filter(text[], text[], text[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_industry_filter(text[], text[], text[], text[]) TO service_role;

COMMIT;

-- VERIFICATION (run after the transaction; these are the numbers to keep):
-- 1. Columns landed:
--   SELECT column_name, data_type FROM information_schema.columns
--   WHERE table_schema='public' AND table_name='companies' AND column_name LIKE 'industry%'
--   ORDER BY column_name;
--   SELECT column_name FROM information_schema.columns
--   WHERE table_schema='public' AND table_name='user_preferences' AND column_name LIKE '%industr%'
--      OR (table_schema='public' AND table_name='user_preferences' AND column_name LIKE '%company_types%')
--   ORDER BY column_name;
-- 2. How many rows filled (after the backfill; before it, 0 is correct):
--   SELECT count(*) AS total,
--          count(*) FILTER (WHERE industry IS NOT NULL) AS classified,
--          round(100.0 * count(*) FILTER (WHERE industry IS NOT NULL) / greatest(count(*), 1), 1) AS pct,
--          count(*) FILTER (WHERE industry_confidence = 'high') AS high,
--          count(*) FILTER (WHERE industry_confidence = 'medium') AS medium
--   FROM public.companies WHERE last_job_count > 0;
-- 3. Coverage weighted by jobs (the number that decides how much of the feed the filter can reach):
--   SELECT count(*) AS active_jobs,
--          count(*) FILTER (WHERE c.industry IS NOT NULL) AS jobs_with_industry,
--          round(100.0 * count(*) FILTER (WHERE c.industry IS NOT NULL) / greatest(count(*),1), 1) AS pct
--   FROM public.jobs j LEFT JOIN public.companies c ON c.id = j.company_id
--   WHERE j.status='active' AND j.is_active=true;
-- 4. The predicate answers:
--   SELECT count(*) FROM public.jobs_matching_industry_filter(ARRAY['healthcare'], ARRAY[]::text[], NULL, NULL);
--   SELECT count(*) FROM public.jobs_matching_industry_filter(ARRAY[]::text[], ARRAY[]::text(), ARRAY['MNC_BIGTECH'], NULL);
--   SELECT count(*) FROM public.jobs_matching_industry_filter(ARRAY['healthcare'], ARRAY[]::text(), ARRAY['MNC_BIGTECH'], NULL);
-- 5. Cost, before turning CM_INDUSTRY_FILTER_RPC on:
--   EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM public.jobs_matching_industry_filter(ARRAY['healthcare'], ARRAY[]::text(), NULL, NULL) LIMIT 25;
--
-- ROLLBACK (only after both API flags are off).
--
-- Two things this block must not do, and it did both until 14 Dec:
--   1. It must not drop user_preferences.preferred_industries or excluded_industries. Those two columns predate this
--      file - 20261208a added them and its 2-arg function reads them - so dropping them here would take a live column
--      away from the function this block is putting back. Only the company-type pair belongs to this file.
--   2. It must not leave the function missing. This file replaces the 2-arg function; a rollback that only drops the
--      4-arg one leaves /api/jobs/recommended (which calls with p_include/p_exclude and relies on the defaults) with
--      no function at all. The 2-arg definition below is the one 20261208a created, restored verbatim.
--
--   DROP FUNCTION IF EXISTS public.jobs_matching_industry_filter(text[], text[], text[], text[]);
--
--   CREATE OR REPLACE FUNCTION public.jobs_matching_industry_filter(p_include text[], p_exclude text[])
--   RETURNS SETOF public.jobs LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
--   DECLARE valid text[] := ARRAY['MNC_BIGTECH','HIGH_PRODUCT_YC','OTHER_STARTUPS','INDIAN_IT_AND_OTHER'];
--   BEGIN
--     IF (p_include IS NOT NULL AND NOT (p_include <@ valid)) OR (p_exclude IS NOT NULL AND NOT (p_exclude <@ valid)) THEN
--       RAISE EXCEPTION 'invalid industry list' USING ERRCODE='22023';
--     END IF;
--     RETURN QUERY SELECT j.* FROM public.jobs j
--       LEFT JOIN public.companies c ON c.id = j.company_id
--       WHERE j.status='active' AND j.is_active=true AND (j.source_type IS NULL OR j.source_type<>'jobspy')
--         AND (coalesce(cardinality(p_include),0)=0 OR c.category = ANY(p_include))
--         AND (coalesce(cardinality(p_exclude),0)=0 OR c.category IS NULL OR NOT (c.category = ANY(p_exclude)));
--   END $$;
--   REVOKE ALL ON FUNCTION public.jobs_matching_industry_filter(text[], text[]) FROM PUBLIC, anon, authenticated;
--   GRANT EXECUTE ON FUNCTION public.jobs_matching_industry_filter(text[], text[]) TO service_role;
--
--   ALTER TABLE public.user_preferences
--     DROP COLUMN IF EXISTS preferred_company_types, DROP COLUMN IF EXISTS excluded_company_types;
--   DROP INDEX IF EXISTS public.companies_industry_idx;
--   ALTER TABLE public.companies
--     DROP CONSTRAINT IF EXISTS companies_industry_check,
--     DROP CONSTRAINT IF EXISTS companies_industry_source_check,
--     DROP CONSTRAINT IF EXISTS companies_industry_confidence_check;
--   ALTER TABLE public.companies
--     DROP COLUMN IF EXISTS industry, DROP COLUMN IF EXISTS industry_source,
--     DROP COLUMN IF EXISTS industry_confidence, DROP COLUMN IF EXISTS industry_matched_term,
--     DROP COLUMN IF EXISTS industry_updated_at;
