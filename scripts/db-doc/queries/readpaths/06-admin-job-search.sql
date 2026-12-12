-- src/lib/admin/adminOps.ts searchJobs: jobs ordered by last_seen_at desc, title/company ilike
SELECT id, title, company, company_id, source, source_type, source_job_id, location, is_active, status,
       posted_at, last_seen_at, apply_url
FROM jobs
ORDER BY last_seen_at DESC
LIMIT 50;
