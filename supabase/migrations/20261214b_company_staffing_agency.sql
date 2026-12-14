-- ============================================================================
-- Migration: 20261214b_company_staffing_agency
-- Exclude staffing agencies, as a flag on the company instead of a list rebuilt
-- inside every request. NOT applied by deploy - the owner runs it.
--
-- WHY
-- Today the exclusion is a hardcoded list of 19 agency names matched against
-- jobs.company on every request (src/lib/jobs/preferenceExclusions.ts). That
-- misses agencies whose trading name differs from the parent, misses agency
-- domains entirely, and cannot be audited or counted: nothing can answer "how
-- many companies does this hide". A boolean on companies can.
--
-- DERIVATION (three sources, strongest recorded; nothing inferred from industry
-- or headcount, and a consultancy is NOT an agency unless one of these says so):
--   name_list        the company name contains a known agency name on word
--                    boundaries, or the name itself says staffing/recruitment.
--   domain_list      canonical_domain is a known agency domain.
--   posting_wording  the company's own postings say it is a staffing or
--                    recruitment agency ("we are a staffing agency").
-- Anything else stays false = not an agency = visible.
--
-- RUN ORDER: 1) PRE-CHECK 2) this file 3) POST-CHECK 4) the count query
-- ============================================================================

-- PRE-CHECK (expect 0 rows):
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema='public' AND table_name='companies'
--      AND column_name IN ('is_staffing_agency','staffing_agency_source','staffing_agency_derived_at');

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS is_staffing_agency boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS staffing_agency_source text,
  ADD COLUMN IF NOT EXISTS staffing_agency_derived_at timestamptz;

DO $$ BEGIN
  ALTER TABLE public.companies ADD CONSTRAINT companies_staffing_agency_source_check
    CHECK (staffing_agency_source IS NULL OR staffing_agency_source IN ('name_list','domain_list','posting_wording'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Flagged companies are the small set; the index makes "hide the flagged ones" cheap.
CREATE INDEX IF NOT EXISTS companies_staffing_agency_idx ON public.companies (is_staffing_agency) WHERE is_staffing_agency;

-- 1. Name: a known agency name on word boundaries, or the name saying staffing/recruitment itself.
UPDATE public.companies c
   SET is_staffing_agency = true,
       staffing_agency_source = 'name_list',
       staffing_agency_derived_at = now()
 WHERE c.is_staffing_agency = false
   AND (
     c.name ~* '\y(robert half|randstad|adecco|manpower|kelly services|hays|michael page|page personnel|kforce|teksystems|insight global|aerotek|apex systems|cybercoders|allegis|robert walters|huxley|computer futures|experis|akkodis|modis|collabera|lancesoft|spectraforce|artech|judge group|gi group|teamlease|team lease|quess|abc consultants|pride technologies|eclerx)\y'
     OR c.name ~* '\y(staffing|recruitment|recruiting|recruiters|talent solutions|manpower services|hr solutions)\y'
   );

-- 2. Domain: the agency's own site.
UPDATE public.companies c
   SET is_staffing_agency = true,
       staffing_agency_source = coalesce(c.staffing_agency_source, 'domain_list'),
       staffing_agency_derived_at = now()
 WHERE c.is_staffing_agency = false
   AND lower(regexp_replace(coalesce(c.canonical_domain, c.domain, ''), '^www\.', '')) = ANY (ARRAY[
     'roberthalf.com','randstad.com','randstadusa.com','adeccogroup.com','adecco.com','manpowergroup.com','manpower.com',
     'kellyservices.com','hays.com','michaelpage.com','kforce.com','teksystems.com','insightglobal.com','aerotek.com',
     'apexsystems.com','cybercoders.com','allegisgroup.com','robertwalters.com','huxley.com','computerfutures.com',
     'experis.com','akkodis.com','modis.com','collabera.com','lancesoft.com','spectraforce.com','artechinfo.com',
     'judge.com','gi-group.com','teamlease.com','quesscorp.com','abcconsultants.com','pridetechgroup.com'
   ]);

-- 3. Posting wording: the company says it is an agency in its own posting.
--    Only explicit self-description counts; "our client" alone is a consultancy
--    pattern as often as an agency one, so it is not used.
UPDATE public.companies c
   SET is_staffing_agency = true,
       staffing_agency_source = coalesce(c.staffing_agency_source, 'posting_wording'),
       staffing_agency_derived_at = now()
 WHERE c.is_staffing_agency = false
   AND EXISTS (
     SELECT 1 FROM public.jobs j
      WHERE j.company_id = c.id
        AND j.is_active = true
        AND coalesce(NULLIF(j.description, ''), '') ~* '\y(we are a staffing agency|we are a recruitment agency|we are a recruiting agency|staffing agency|recruitment agency|recruiting agency|staffing firm|recruitment firm)\y'
   );

COMMIT;

-- POST-CHECK (expect 3 columns, 0 rows):
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema='public' AND table_name='companies'
--      AND column_name IN ('is_staffing_agency','staffing_agency_source','staffing_agency_derived_at');
--   SELECT count(*) FROM public.companies WHERE is_staffing_agency AND staffing_agency_source IS NULL;
--
-- HOW MANY IT FLAGS (this is the number to report; also the share of active jobs it hides):
--   SELECT coalesce(staffing_agency_source,'none') AS source, count(*) FROM public.companies GROUP BY 1 ORDER BY 2 DESC;
--   SELECT count(*) FILTER (WHERE c.is_staffing_agency)::numeric / count(*)::numeric AS share_of_active_jobs
--     FROM public.jobs j LEFT JOIN public.companies c ON c.id = j.company_id WHERE j.is_active = true;
--   SELECT name, staffing_agency_source FROM public.companies WHERE is_staffing_agency ORDER BY name LIMIT 50;
--
-- RE-DERIVE (idempotent):
--   UPDATE public.companies SET is_staffing_agency = false, staffing_agency_source = NULL, staffing_agency_derived_at = NULL
--    WHERE staffing_agency_source IS NOT NULL;
--   then re-run steps 1-3 above.
--
-- ROLLBACK (while CM_COMPANY_FILTERS_RPC is off):
--   DROP FUNCTION IF EXISTS public.jobs_matching_company_filters(text[], text[], text[], text[], boolean);
--   ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_staffing_agency_source_check;
--   DROP INDEX IF EXISTS public.companies_staffing_agency_idx;
--   ALTER TABLE public.companies
--     DROP COLUMN IF EXISTS is_staffing_agency,
--     DROP COLUMN IF EXISTS staffing_agency_source,
--     DROP COLUMN IF EXISTS staffing_agency_derived_at;

-- ============================================================================
-- The filter side: the industry RPC (both axes, as 20261214a_company_industry.sql
-- declares it), plus the agency flag, in one relation. Two relation-returning RPCs
-- cannot be combined in one PostgREST request, so the agency exclusion joins that
-- function instead of becoming a third.
-- Unknown is kept: a job with no company row is never hidden by either.
-- ============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

-- The industry RPC's body, plus the agency flag. Its two axes are kept exactly as 20261214a_company_industry.sql
-- declares them (industry over companies.industry, company type over companies.category), so this function is a
-- drop-in replacement for it and the route can switch with one flag.
DROP FUNCTION IF EXISTS public.jobs_matching_company_filters(text[], text[], text[], text[], boolean);

CREATE OR REPLACE FUNCTION public.jobs_matching_company_filters(
  p_include_industries text[],
  p_exclude_industries text[],
  p_type_include text[],
  p_type_exclude text[],
  p_exclude_staffing boolean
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
  IF (p_include_industries IS NOT NULL AND NOT (p_include_industries <@ valid_industries))
     OR (p_exclude_industries IS NOT NULL AND NOT (p_exclude_industries <@ valid_industries)) THEN
    RAISE EXCEPTION 'invalid industry list' USING ERRCODE = '22023';
  END IF;
  IF (p_type_include IS NOT NULL AND NOT (p_type_include <@ valid_types))
     OR (p_type_exclude IS NOT NULL AND NOT (p_type_exclude <@ valid_types)) THEN
    RAISE EXCEPTION 'invalid company type list' USING ERRCODE = '22023';
  END IF;

  -- Include axes: only jobs whose company carries a real value in the list.
  -- Exclude axes and the agency flag: a company with no value, or no company at all, is KEPT
  -- (unknown is not a match, and an exclusion must never hide a row we cannot judge).
  RETURN QUERY
    SELECT j.*
    FROM public.jobs j
    LEFT JOIN public.companies c ON c.id = j.company_id
    WHERE j.status = 'active'
      AND j.is_active = true
      AND (j.source_type IS NULL OR j.source_type <> 'jobspy')
      AND (coalesce(cardinality(p_include_industries), 0) = 0 OR c.industry = ANY (p_include_industries))
      AND (coalesce(cardinality(p_exclude_industries), 0) = 0 OR c.industry IS NULL OR NOT (c.industry = ANY (p_exclude_industries)))
      AND (coalesce(cardinality(p_type_include), 0) = 0 OR c.category = ANY (p_type_include))
      AND (coalesce(cardinality(p_type_exclude), 0) = 0 OR c.category IS NULL OR NOT (c.category = ANY (p_type_exclude)))
      AND (coalesce(p_exclude_staffing, false) = false OR c.id IS NULL OR c.is_staffing_agency = false);
END $$;
REVOKE ALL ON FUNCTION public.jobs_matching_company_filters(text[], text[], text[], text[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_matching_company_filters(text[], text[], text[], text[], boolean) TO service_role;
COMMIT;

-- POST-CHECK:
--   SELECT count(*) FROM public.jobs_matching_company_filters(ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::text[], false);   -- = active job count
--   SELECT count(*) FROM public.jobs_matching_company_filters(ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::text[], true);    -- <= the line above
