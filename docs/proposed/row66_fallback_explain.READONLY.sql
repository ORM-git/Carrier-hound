-- Row 66: read-only plan check for the fallback retriever query (SEARCH_RETRIEVER_UNION_ENABLED).
-- READ-ONLY: EXPLAIN (ANALYZE) of a SELECT changes no data. Run on production in the Supabase SQL editor at any time;
-- the flag does not need to be on (the query shape is fixed by src/lib/jobs/retrieverUnion.ts).
-- Save each plan's text output to its own file and run:  node scripts/check-row66-explain.mjs <plan.txt>
--
-- PASS rule (per plan): plan text present, a Limit node, and no Seq Scan on jobs / jobs_public / job_descriptions.
-- Expected index: Bitmap Index Scan on idx_jobs_title_trgm (20261001) or jobs_title_trgm_idx (20261106k).
-- An Index Scan on a posted_at index with a Filter is also acceptable (no Seq Scan); the checker names the index used.
-- FAIL (Seq Scan on jobs): send the plan to the agent; do NOT turn the flag on.

-- Preflight: the trigram index exists and is valid (expect at least one row with indisvalid = true).
SELECT c.relname AS index_name, i.indisvalid
FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
WHERE c.relname IN ('idx_jobs_title_trgm', 'jobs_title_trgm_idx');

-- Plan A: three words, default sort (what the route sends for q=senior rust engineer, page 1, pageSize 20).
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title
FROM public.jobs
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true
  AND status = 'active'
  AND (title ILIKE '%senior%' OR title ILIKE '%rust%' OR title ILIKE '%engineer%')
ORDER BY posted_at DESC NULLS LAST, id DESC
LIMIT 21;

-- Plan B: five words (the cap), sortBy=match (verified first).
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title
FROM public.jobs
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true
  AND status = 'active'
  AND (title ILIKE '%react%' OR title ILIKE '%native%' OR title ILIKE '%mobile%' OR title ILIKE '%developer%' OR title ILIKE '%remote%')
ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC
LIMIT 21;

-- Rollback: nothing to roll back (no writes).
