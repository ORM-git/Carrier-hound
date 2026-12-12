-- src/lib/jobs/service.ts buildBaseQuery (guest): jobs_public, visible-source filter,
-- is_active + status active, order posted_at desc nulls last, pool of 1000.
SELECT id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at,
       last_seen_at, posted_at, created_at, status, is_active, category, country, country_code,
       company, salary_text, salary_min, salary_max, currency, salary_period, top_keywords, is_remote
FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 1000;
