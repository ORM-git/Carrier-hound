-- ============================================================================
-- Migration: 20261214a_company_stage
-- Company stage: Early / Growth / Late / Public, derived only from evidence we
-- actually hold. NOT applied by deploy - the owner runs it.
--
-- WHY THIS SHAPE
-- There is no funding data and no headcount column in this database: companies
-- has no size field, and company_profile_facts holds 0 rows today. So nothing is
-- invented. A company gets a stage only when one of two evidence sources says so,
-- and the row records which one:
--   employee_count_range  a company_profile_facts fact (official site / report),
--                         banded by the upper bound of the stated headcount.
--   posting_funding_mention  the company's own active postings name a funding
--                         stage ("we raised a Series B", "publicly traded on the
--                         NASDAQ"). The strongest single mention wins; the count
--                         of postings that mention it is kept as evidence.
-- Every other company stays NULL = unknown. Nothing defaults to a stage.
--
-- MEASURED BEFORE WRITING THIS (14 Dec 2026, production):
--   companies 31,262; company_profile_facts 0 rows; 0 of 1,000 sampled active
--   postings mentioned a funding round, IPO or listing. Expect near-zero coverage
--   on the day it runs; the point is that the column, the derivation and the
--   audit trail exist, and coverage becomes real the day size data lands.
--
-- RUN ORDER: 1) PRE-CHECK  2) this file  3) POST-CHECK  4) coverage query
-- ============================================================================

-- PRE-CHECK (expect 0 rows, 0 columns):
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema='public' AND table_name='companies'
--      AND column_name IN ('stage','stage_source','stage_derived_at');

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS stage text,
  ADD COLUMN IF NOT EXISTS stage_source text,
  ADD COLUMN IF NOT EXISTS stage_derived_at timestamptz;

DO $$ BEGIN
  ALTER TABLE public.companies ADD CONSTRAINT companies_stage_check
    CHECK (stage IS NULL OR stage IN ('early','growth','late','public'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.companies ADD CONSTRAINT companies_stage_source_check
    CHECK (stage_source IS NULL OR stage_source IN ('employee_count_range','posting_funding_mention'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A stage is only meaningful with its source, and vice versa.
DO $$ BEGIN
  ALTER TABLE public.companies ADD CONSTRAINT companies_stage_source_paired
    CHECK ((stage IS NULL) = (stage_source IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS companies_stage_idx ON public.companies (stage) WHERE stage IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 1. Headcount band, from a fresh employee_count_range fact.
--    Bands follow the stated upper bound: <=50 early, <=500 growth, >500 late.
--    A band with no readable number is left alone rather than guessed.
-- ----------------------------------------------------------------------------
WITH band AS (
  SELECT f.company_id,
         (SELECT max(NULLIF(replace(x, ',', ''), '')::int)
            FROM unnest(string_to_array(regexp_replace(f.fact_value, '[^0-9]+', ' ', 'g'), ' ')) AS x
           WHERE NULLIF(replace(x, ',', ''), '') ~ '^[0-9]{1,7}$') AS upper_bound
    FROM public.company_profile_facts f
   WHERE f.fact_key = 'employee_count_range'
     AND f.fact_status = 'fresh'
)
UPDATE public.companies c
   SET stage = CASE WHEN b.upper_bound <= 50 THEN 'early'
                    WHEN b.upper_bound <= 500 THEN 'growth'
                    ELSE 'late' END,
       stage_source = 'employee_count_range',
       stage_derived_at = now()
  FROM band b
 WHERE c.id = b.company_id
   AND b.upper_bound IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Funding wording in the company's own postings.
--    Only the company's own board rows count (source_type is not an aggregator),
--    and only an explicit mention of a round or a listing counts. The most
--    advanced mention decides the stage; ties keep the strongest evidence.
--    Cheap prefilter first (ILIKE) so the regex runs on a small set.
-- ----------------------------------------------------------------------------
WITH posting AS (
  SELECT j.company_id,
         coalesce(NULLIF(j.description, ''), jd.description_text) AS body
    FROM public.jobs j
    LEFT JOIN public.job_descriptions jd ON jd.job_id = j.id
   WHERE j.is_active = true
     AND j.status = 'active'
     AND j.company_id IS NOT NULL
     AND (j.source_type IS NULL OR j.source_type <> 'aggregator')
     AND coalesce(NULLIF(j.description, ''), jd.description_text) ILIKE ANY (ARRAY[
           '%series a%','%series b%','%series c%','%series d%','%series e%','%series f%',
           '%seed round%','%seed-stage%','%seed stage%','%pre-seed%','%pre ipo%','%pre-ipo%',
           '%publicly traded%','%nasdaq%','%nyse%','%listed on%','%ipo%'])
),
scored AS (
  SELECT company_id,
         CASE
           WHEN body ~* '\m(publicly traded|nasdaq|nyse|listed on the (nasdaq|nyse|lse)|stock exchange)\M' THEN 'public'
           WHEN body ~* '\m(series [c-f]|pre-?ipo|ipo)\M' THEN 'late'
           WHEN body ~* '\mseries b\M' THEN 'growth'
           WHEN body ~* '\m(series a|seed round|seed-stage|seed stage|pre-seed|seed funded)\M' THEN 'early'
           ELSE NULL
         END AS stage
    FROM posting
),
ranked AS (
  SELECT company_id,
         stage,
         count(*) AS mentions,
         row_number() OVER (
           PARTITION BY company_id
           ORDER BY CASE stage WHEN 'public' THEN 4 WHEN 'late' THEN 3 WHEN 'growth' THEN 2 WHEN 'early' THEN 1 ELSE 0 END DESC,
                    count(*) DESC
         ) AS rn
    FROM scored
   WHERE stage IS NOT NULL
   GROUP BY company_id, stage
)
UPDATE public.companies c
   SET stage = r.stage,
       stage_source = 'posting_funding_mention',
       stage_derived_at = now()
  FROM ranked r
 WHERE c.id = r.company_id
   AND r.rn = 1
   AND c.stage IS NULL;   -- never overwrite the official-site band with posting wording

COMMIT;

-- POST-CHECK (expect 3 columns, 0 rows):
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema='public' AND table_name='companies'
--      AND column_name IN ('stage','stage_source','stage_derived_at');
--   SELECT count(*) FROM public.companies WHERE (stage IS NULL) <> (stage_source IS NULL);
--
-- COVERAGE (this is the number the filter waits for; run it and keep it):
--   SELECT coalesce(stage,'unknown') AS stage, coalesce(stage_source,'none') AS source, count(*)
--     FROM public.companies GROUP BY 1,2 ORDER BY 3 DESC;
--   SELECT count(*) FILTER (WHERE stage IS NOT NULL)::numeric / count(*)::numeric AS known_share
--     FROM public.companies;
--   -- and the share of ACTIVE JOBS whose company has a known stage, which is what a reader would feel:
--   SELECT count(*) FILTER (WHERE c.stage IS NOT NULL)::numeric / count(*)::numeric
--     FROM public.jobs j LEFT JOIN public.companies c ON c.id = j.company_id
--    WHERE j.is_active = true;
--
-- RE-DERIVE (idempotent: clears what this migration wrote, then re-runs the two steps above):
--   UPDATE public.companies SET stage = NULL, stage_source = NULL, stage_derived_at = NULL
--    WHERE stage_source IN ('employee_count_range','posting_funding_mention');
--
-- ROLLBACK (safe while nothing reads the columns):
--   ALTER TABLE public.companies
--     DROP CONSTRAINT IF EXISTS companies_stage_check,
--     DROP CONSTRAINT IF EXISTS companies_stage_source_check,
--     DROP CONSTRAINT IF EXISTS companies_stage_source_paired;
--   DROP INDEX IF EXISTS public.companies_stage_idx;
--   ALTER TABLE public.companies
--     DROP COLUMN IF EXISTS stage, DROP COLUMN IF EXISTS stage_source, DROP COLUMN IF EXISTS stage_derived_at;
