-- src/app/api/jobs/recommended/route.ts: the service-key branch reads jobs directly (targetTable is
-- "jobs" only when hasServiceKey, else "jobs_public"). It sends .eq("status","active") at :335 and
-- .eq("is_active", true) at :338, the visible-source filter, order posted_at desc nulls last then id
-- desc, range 0..999. Both predicates are in the statement, which is what lets the partial index apply.
SELECT id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type,
       salary_text, salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at,
       category, country, country_code
FROM jobs
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND status = 'active' AND is_active = true
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 1000;
