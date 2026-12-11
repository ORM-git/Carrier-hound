-- src/lib/jobs/service.ts public detail fetch: jobs_public by id
SELECT id, title, location, category, remote, remote_scope, remote_eligibility, country_code, job_type,
       verified, posted_at, created_at, status, is_active
FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND id = '00000000-0000-0000-0000-000000000000';
