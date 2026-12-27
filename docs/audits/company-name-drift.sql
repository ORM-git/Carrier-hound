-- READ-ONLY audit (Database row 65). Writes nothing. Run in the Supabase SQL editor.
SET LOCAL statement_timeout = '20s';
-- 1. Total drift between the denormalized jobs.company and companies.name for linked, active jobs.
SELECT count(*) AS drifted_active_jobs
FROM public.jobs j
JOIN public.companies c ON c.id = j.company_id
WHERE j.is_active = true
  AND lower(btrim(j.company)) IS DISTINCT FROM lower(btrim(c.name));
-- 2. Top 20 companies by affected jobs.
SELECT c.id, c.name AS companies_name, j.company AS jobs_company, count(*) AS jobs
FROM public.jobs j
JOIN public.companies c ON c.id = j.company_id
WHERE j.is_active = true
  AND lower(btrim(j.company)) IS DISTINCT FROM lower(btrim(c.name))
GROUP BY c.id, c.name, j.company
ORDER BY jobs DESC
LIMIT 20;
