-- PROPOSED, READ-ONLY. Row 13 source-by-country inventory. The owner runs this in the Supabase SQL editor.
-- No data or schema is changed: SELECT only. Paste the outputs into docs/country-coverage.md (section "Live").
-- Same numbers as scripts/source-country-inventory.ts (A, C) plus the per-board `source` split (B), which
-- jobs_public does not expose.

-- PRE-CHECK: the view and the columns this file reads exist. Expect 3 rows (country_code, source_type, id)
-- for jobs_public and 2 rows (source, country_code) for jobs. If fewer, stop and report.
SELECT table_name, column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND ((table_name = 'jobs_public' AND column_name IN ('country_code', 'source_type', 'id'))
    OR (table_name = 'jobs' AND column_name IN ('source', 'country_code')))
ORDER BY 1, 2;

SET statement_timeout = '30s'; -- session-only; no data change

-- A) Active jobs per source_type and country_code, from jobs_public (the active view).
SELECT coalesce(nullif(source_type, ''), 'NULL') AS source_type,
       coalesce(nullif(upper(trim(country_code)), ''), 'NULL') AS country_code,
       count(*) AS active_jobs
FROM public.jobs_public
GROUP BY 1, 2
ORDER BY 3 DESC;

-- B) Active, visible jobs per board `source` and country_code (same active rule as jobs_public;
--    jobspy hidden as in src/lib/jobs/sourcePolicy.ts VISIBLE_SOURCE_FILTER).
SELECT coalesce(nullif(source, ''), 'NULL') AS source,
       coalesce(nullif(upper(trim(country_code)), ''), 'NULL') AS country_code,
       count(*) AS active_jobs
FROM public.jobs
WHERE (is_active = true OR status = 'active')
  AND (source_type IS NULL OR source_type <> 'jobspy')
GROUP BY 1, 2
ORDER BY 3 DESC;

-- C) Offered countries (SUPPORTED_COUNTRIES in src/lib/countries.ts) with zero active visible jobs.
--    Keep this VALUES list equal to SUPPORTED_COUNTRIES (Worldwide excluded).
WITH offered(code) AS (VALUES
  ('US'),('GB'),('CA'),('IN'),('DE'),('FR'),('NL'),('AU'),('ES'),('BR'),('SG'),('IE'),('JP'),('MX'),('PL'),('IL'),
  ('SE'),('IT'),('CH'),('PT'),('FI'),('PH'),('HU'),('AE'),('BE'),('RO'),('BG'),('DK'),('AT'),('EE'),('GR'),('CY'),
  ('CZ'),('LU'),('LT'),('NO'),('NZ'),('LV'),('HR'),('SI'),('SK'),('MT'),('KR'),('CN'),('VN'),('RS'),('CO'),('TW'),
  ('TH'),('MY'),('CL'),('ID'),('CR'),('SA'),('AR'),('TR'),('EG'),('ZA'),('NA'),('GE'),('PE'),('UA'),('LK'),('PK'),
  ('UY'),('PA'),('IS'),('KE'),('MA'),('MU'),('NP'),('PR'),('UZ')
)
SELECT o.code
FROM offered o
WHERE NOT EXISTS (
  SELECT 1 FROM public.jobs_public j
  WHERE upper(trim(j.country_code)) = o.code
    AND (j.source_type IS NULL OR j.source_type <> 'jobspy')
)
ORDER BY 1;
