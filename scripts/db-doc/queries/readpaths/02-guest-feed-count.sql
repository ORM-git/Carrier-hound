-- same query with count: exact, which is what the feed requests on every page load
SELECT count(*) FROM jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true AND status = 'active';
