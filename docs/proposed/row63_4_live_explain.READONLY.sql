-- Row 63/64 step 4 (verify, READ-ONLY). Run AFTER steps 1-3 report done AND the FTS search deploy is live.
-- No data is changed. Expect the plan to show a Bitmap Index Scan on jobs_search_vector_idx, not a Seq Scan on jobs.
-- A Seq Scan here means the index is invalid (see the step-3 indisvalid check) or the column is still empty: stop and send the plan.
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title
FROM public.jobs
WHERE search_vector @@ websearch_to_tsquery('english', 'react developer')
  AND is_active = true
  AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 25;

-- Same shape through the exact or() clause the route sends (FTS OR legacy substring), one word:
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title
FROM public.jobs
WHERE (
  search_vector @@ websearch_to_tsquery('english', 'react')
  OR title ILIKE '%react%' OR company ILIKE '%react%' OR location ILIKE '%react%'
  OR category ILIKE '%react%' OR description ILIKE '%react%'
)
  AND is_active = true
  AND status = 'active'
ORDER BY posted_at DESC NULLS LAST
LIMIT 25;
