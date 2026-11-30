-- Row 63 FTS / trigram preflight. PROPOSED, NOT EXECUTED. Owner runs it read-only and pastes the output.
-- It only reads catalog views and runs EXPLAIN (ANALYZE) on SELECTs inside a READ ONLY transaction rolled back at the end.
-- Index names come from supabase/migrations/20261001_filter_upgrades.sql and 20261106k_autocomplete_pg_trgm.sql.
--
-- Pass/fail criteria (judged offline by evaluateFtsPreflight in src/lib/search/searchRankingContracts.ts):
--   1. jobs_search_vector_idx exists (required). The trigram indexes are reported; both
--      idx_jobs_title_trgm and jobs_title_trgm_idx may exist (duplicate title trigram indexes).
--   2. fts_title_company_desc plan uses jobs_search_vector_idx.
--   3. trgm_title_ilike plan uses idx_jobs_title_trgm or jobs_title_trgm_idx.
--   4. Each plan's execution time <= the owner's maxExecutionMs (no default here).

BEGIN TRANSACTION READ ONLY;

-- 1. Indexes on public.jobs
SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'jobs'
  AND indexname IN ('jobs_search_vector_idx', 'idx_jobs_title_trgm', 'idx_jobs_company_trgm', 'idx_jobs_location_trgm', 'jobs_title_trgm_idx')
ORDER BY indexname;

-- 2. Table and index sizes
SELECT pg_size_pretty(pg_total_relation_size('public.jobs')) AS jobs_total,
       pg_size_pretty(pg_relation_size('public.jobs')) AS jobs_heap,
       (SELECT reltuples::bigint FROM pg_class WHERE oid = 'public.jobs'::regclass) AS est_rows;
SELECT indexrelname, pg_size_pretty(pg_relation_size(indexrelid)) AS size, idx_scan
FROM pg_stat_user_indexes WHERE relname = 'jobs' ORDER BY indexrelname;

-- 3. queryId = fts_title_company_desc
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT id, ts_rank(search_vector, q) AS rank
FROM public.jobs, websearch_to_tsquery('english', 'backend engineer') q
WHERE search_vector @@ q AND is_active
ORDER BY rank DESC LIMIT 50;

-- 4. queryId = trgm_title_ilike
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT id FROM public.jobs WHERE title ILIKE '%backend engineer%' AND is_active LIMIT 50;

ROLLBACK;
