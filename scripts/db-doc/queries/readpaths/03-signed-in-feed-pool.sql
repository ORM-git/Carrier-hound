-- src/app/api/jobs/recommended/route.ts: service-role client reads jobs directly,
-- status active, visible-source filter, order posted_at desc nulls last then id desc, pool 1000.
SELECT id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type,
       salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at,
       category, country, country_code
FROM jobs
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND status = 'active'
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 1000;
