-- src/lib/jobs/radarAggregate.ts: 1000-row chunks of jobs_public, no order by
SELECT id, company, title, location, country_code, remote_scope, remote_eligibility, verified
FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true AND status = 'active'
LIMIT 1000 OFFSET 0;
