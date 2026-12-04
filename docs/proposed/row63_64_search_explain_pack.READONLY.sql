-- Rows 63/64: search index proof pack. READ-ONLY: plain EXPLAIN (no ANALYZE), so nothing is executed or changed.
-- Owner runs it with psql and saves the output, then: node scripts/check-search-explain.mjs <saved.txt>
--   psql "$DATABASE_URL" -X -f docs/proposed/row63_64_search_explain_pack.READONLY.sql > explain.txt
-- Each query is preceded by an \echo marker the checker splits on: "=== <id> require-index|no-seqscan".
-- PASS rule per query:
--   require-index: the plan names jobs_search_vector_idx AND has no "Seq Scan on jobs".
--   no-seqscan:    the plan has no "Seq Scan on jobs" (any index is fine).
-- Shapes mirror src/app/api/jobs/search/route.ts + src/lib/jobs/searchFts.ts on main 9cbc964a:
-- base filter is_active AND status='active' AND (source_type IS NULL OR source_type <> 'jobspy').
-- PREFLIGHT (read-only): the index exists and is valid. Expect 1 row, indisvalid = true.
SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'jobs_search_vector_idx';

\echo '=== Q1_fts_one_word require-index'
EXPLAIN SELECT id FROM public.jobs
WHERE is_active = true AND status = 'active' AND (source_type IS NULL OR source_type <> 'jobspy')
  AND search_vector @@ websearch_to_tsquery('english', 'react')
ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC LIMIT 26;

\echo '=== Q2_fts_multi_word require-index'
EXPLAIN SELECT id FROM public.jobs
WHERE is_active = true AND status = 'active' AND (source_type IS NULL OR source_type <> 'jobspy')
  AND search_vector @@ websearch_to_tsquery('english', 'react developer')
ORDER BY posted_at DESC NULLS LAST LIMIT 200;

\echo '=== Q3_route_one_word_fts_or_ilike require-index'
-- The exact one-word or() the route sends today (FTS OR five ILIKEs). description/category ILIKE have no index,
-- so this is EXPECTED TO FAIL on main until the unindexed branches are dropped (that change is #1139, not this pack).
EXPLAIN SELECT id FROM public.jobs
WHERE is_active = true AND status = 'active' AND (source_type IS NULL OR source_type <> 'jobspy')
  AND (search_vector @@ websearch_to_tsquery('english', 'react')
       OR title ILIKE '%react%' OR company ILIKE '%react%' OR location ILIKE '%react%'
       OR category ILIKE '%react%' OR description ILIKE '%react%')
ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC LIMIT 26;

\echo '=== Q4_route_multi_word_fts_or_ilike require-index'
EXPLAIN SELECT id FROM public.jobs
WHERE is_active = true AND status = 'active' AND (source_type IS NULL OR source_type <> 'jobspy')
  AND (search_vector @@ websearch_to_tsquery('english', 'react developer')
       OR ((title ILIKE '%react%' OR company ILIKE '%react%' OR location ILIKE '%react%' OR category ILIKE '%react%' OR description ILIKE '%react%')
       AND (title ILIKE '%developer%' OR company ILIKE '%developer%' OR location ILIKE '%developer%' OR category ILIKE '%developer%' OR description ILIKE '%developer%')))
ORDER BY posted_at DESC NULLS LAST LIMIT 200;

\echo '=== Q5_fts_keyset_page2 require-index'
-- Page 2 through the match-sort keyset predicate (keysetAfterFilter, verified=true cursor).
EXPLAIN SELECT id FROM public.jobs
WHERE is_active = true AND status = 'active' AND (source_type IS NULL OR source_type <> 'jobspy')
  AND search_vector @@ websearch_to_tsquery('english', 'react')
  AND (verified = false OR (verified = true AND (posted_at < '2026-12-01T00:00:00+00:00' OR (posted_at = '2026-12-01T00:00:00+00:00' AND id < '00000000-0000-4000-8000-000000000001') OR posted_at IS NULL)))
ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC LIMIT 26;

\echo '=== Q6_browse_no_query no-seqscan'
EXPLAIN SELECT id FROM public.jobs
WHERE is_active = true AND status = 'active' AND (source_type IS NULL OR source_type <> 'jobspy')
ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC LIMIT 26;

\echo '=== Q7_title_only_trgm no-seqscan'
-- Reference: the indexed (trigram) branch alone, for comparison with Q3.
EXPLAIN SELECT id FROM public.jobs
WHERE is_active = true AND status = 'active' AND title ILIKE '%react%'
ORDER BY posted_at DESC NULLS LAST LIMIT 26;
