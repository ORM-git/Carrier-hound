-- =============================================================================
-- Row 13: live job counts per country vs the country options the UI offers. SELECT ONLY.
-- Query A output is the CSV that refreshes docs/country-coverage-matrix.md (#1039):
--   npx tsx scripts/country-coverage-matrix.ts --out docs/country-coverage-matrix.md --live <export.csv>
-- then `npx tsx scripts/check-country-options.ts` prints the offered-vs-covered table.
-- =============================================================================

-- A. Live counts per country (same shape as the #1039 export).
SELECT coalesce(upper(country_code), 'NULL') AS country_code,
       count(*) AS live_jobs,
       count(DISTINCT source) AS distinct_sources,
       count(DISTINCT company_id) AS distinct_companies,
       max(posted_at) AS freshest_posted_at
FROM public.jobs
WHERE status = 'active' AND is_active = true
  AND (source_type IS NULL OR source_type <> 'jobspy')   -- VISIBLE_SOURCE_FILTER
GROUP BY 1 ORDER BY 2 DESC;

-- B. Offered countries below the threshold.
-- >>> PROPOSED THRESHOLD: 20 live jobs (owner decision pending; same value as PROPOSED_MIN_LIVE_JOBS). <<<
-- The VALUES list is SUPPORTED_COUNTRIES in src/lib/countries.ts on 4 Dec 2026 (the full filter/settings pickers).
WITH offered(code) AS (VALUES
  ('US'),('GB'),('CA'),('IN'),('DE'),('FR'),('NL'),('AU'),('ES'),('BR'),('SG'),('IE'),('JP'),('MX'),
  ('PL'),('IL'),('SE'),('IT'),('CH'),('PT'),('FI'),('PH'),('HU'),('AE'),('BE'),('RO'),('BG'),('DK'),
  ('AT'),('EE'),('GR'),('CY'),('CZ'),('LU'),('LT'),('NO'),('NZ'),('LV'),('HR'),('SI'),('SK'),('MT'),
  ('KR'),('CN'),('VN'),('RS'),('CO'),('TW'),('TH'),('MY'),('CL'),('ID'),('CR'),('SA'),('AR'),('TR'),
  ('EG'),('ZA'),('NA'),('GE'),('PE'),('UA'),('LK'),('PK'),('UY'),('PA'),('IS'),('KE'),('MA'),('MU'),
  ('NP'),('PR'),('UZ')),
live AS (
  SELECT upper(country_code) AS code, count(*) AS live_jobs FROM public.jobs
  WHERE status = 'active' AND is_active = true AND (source_type IS NULL OR source_type <> 'jobspy') AND country_code IS NOT NULL
  GROUP BY 1)
SELECT o.code, coalesce(l.live_jobs, 0) AS live_jobs, coalesce(l.live_jobs, 0) >= 20 AS meets_proposed_threshold
FROM offered o LEFT JOIN live l USING (code) ORDER BY live_jobs;
-- PASS (for the owner's decision): every row meets_proposed_threshold = true. FAIL: any false row is an offered
-- country with too little inventory. Compare with the pinned list in scripts/fixtures/country-options-known-gaps.json.
