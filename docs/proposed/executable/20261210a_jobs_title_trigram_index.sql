-- PROPOSED, NOT APPLIED. Owner-run.
-- WHAT TO RUN: the one statement in STEP 1. Nothing else is required.
--
-- Why: /jobs dies for any signed-in user with a saved resume. The page reads jobs_public with
-- or=(title.ilike.%t1%,... ten terms), source_type visible, is_active=true, status='active',
-- order posted_at desc nulls last, limit 1000, plus an exact count over the same filters.
-- A leading-wildcard ILIKE cannot use a btree index, so without a trigram index the OR has to scan the
-- corpus for every branch. Measured on the live database after this index existed: the request plans as a
-- BitmapOr over six trigram index scans, 1802 rows, 1910 heap blocks, about 330ms execution, so the index
-- is not what made that request slow and it did not move the page latency.
--
-- This uses its own index name on purpose. An older migration (20261001_filter_upgrades.sql)
-- creates idx_jobs_title_trgm with an unqualified operator class, which can fail to resolve when
-- pg_trgm lives in the extensions schema, so that index may exist, may be broken, or may never
-- have been built. A distinct name means this statement cannot collide with any of those cases:
-- it builds a good index beside whatever is there and the planner chooses between them.
-- Safe to re-run: IF NOT EXISTS plus CONCURRENTLY.
--
-- Locking: CONCURRENTLY takes only SHARE UPDATE EXCLUSIVE, so reads and ingest keep working.
-- Nothing needs pausing. Expect a few seconds at a corpus of tens of thousands of rows, and
-- roughly a minute or two per million rows, doubled because CONCURRENTLY makes two passes.

-- ---------------------------------------------------------------------------
-- STEP 1 - the statement to run. One paste, no branch.
--
-- Run it as a plain statement with NO BEGIN around it: CREATE INDEX CONCURRENTLY cannot run inside a
-- transaction block, so wrapping it fails with "cannot run inside a transaction block".
-- ---------------------------------------------------------------------------
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_title_trgm_v2
  ON public.jobs USING GIN (title extensions.gin_trgm_ops);

-- If it fails with "operator class gin_trgm_ops does not exist", pg_trgm lives in public on this
-- project instead of extensions: remove the `extensions.` prefix and run the same statement again.
-- That is the only fallback needed. The only other way it fails is pg_trgm not being installed at
-- all, which it is (it was installed for autocomplete).

-- ---------------------------------------------------------------------------
-- OPTIONAL VERIFICATION. Not steps: nothing below has to run for the fix to work.
-- ---------------------------------------------------------------------------

-- What is on the table now (before or after STEP 1): corpus size, and every trigram index on title.
SELECT (SELECT count(*) FROM public.jobs) AS jobs_rows,
       pg_size_pretty(pg_total_relation_size('public.jobs')) AS jobs_total_size,
       (SELECT extnamespace::regnamespace::text FROM pg_extension WHERE extname = 'pg_trgm') AS pg_trgm_schema,
       (SELECT string_agg(indexname || ' ' || indexdef, E'\n') FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'jobs'
           AND indexdef ILIKE '%gin%' AND indexdef ILIKE '%title%'
           AND indexdef ILIKE '%trgm%') AS title_trigram_indexes;

-- Expect indisvalid = true on the new index. If it is false, an attempt was interrupted:
-- drop and re-run STEP 1 once.
SELECT i.indexrelid::regclass AS index_name, i.indisvalid, i.indisready,
       pg_size_pretty(pg_relation_size(i.indexrelid)) AS index_size
FROM pg_index i
WHERE i.indexrelid = 'public.idx_jobs_title_trgm_v2'::regclass;

-- The plan, before and after STEP 1. Run it twice and keep both outputs. Replace the ten ILIKE
-- terms with the ten from the failing request (the or= parameter in the request URL) if you want
-- it exact; the shape and the term count are what matter.
-- What you want to change: "Seq Scan on jobs" becomes a Bitmap Index Scan on the new index, and
-- Execution Time drops well under a second. If it stays a Seq Scan after the index exists, the
-- terms are too common to be worth indexing, and the fix is fewer and better terms, not the index.
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title, location, category, remote, remote_scope, remote_eligibility,
       country_code, job_type, verified, posted_at, created_at, first_seen_at
FROM public.jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true
  AND status = 'active'
  AND (title ILIKE '%summary%'
    OR title ILIKE '%b.tech%'
    OR title ILIKE '%react%'
    OR title ILIKE '%node%'
    OR title ILIKE '%typescript%'
    OR title ILIKE '%javascript%'
    OR title ILIKE '%frontend%'
    OR title ILIKE '%full stack%'
    OR title ILIKE '%developer%'
    OR title ILIKE '%engineer%')
ORDER BY posted_at DESC NULLS LAST
OFFSET 0 LIMIT 1000;

-- The other half PostgREST runs for count: "exact", with no LIMIT, so it cannot stop early.
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*)
FROM public.jobs_public
WHERE (source_type IS NULL OR source_type <> 'jobspy')
  AND is_active = true
  AND status = 'active'
  AND (title ILIKE '%summary%'
    OR title ILIKE '%b.tech%'
    OR title ILIKE '%react%'
    OR title ILIKE '%node%'
    OR title ILIKE '%typescript%'
    OR title ILIKE '%javascript%'
    OR title ILIKE '%frontend%'
    OR title ILIKE '%full stack%'
    OR title ILIKE '%developer%'
    OR title ILIKE '%engineer%');

-- If the optional check shows an older title trigram index that is now redundant, this removes it.
-- Not needed for correctness, and only worth doing once the new index is valid.
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_title_trgm;

-- Rollback: DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_title_trgm_v2;
