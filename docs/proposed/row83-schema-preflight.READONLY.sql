-- Row 83 schema and rollout preflight. PROPOSED, NOT EXECUTED. The owner runs it read-only and pastes the output.
-- Catalog reads and EXPLAIN (ANALYZE) of SELECTs only, inside a READ ONLY transaction that is rolled back.
-- Pass/fail criteria: ROW83_PREFLIGHT.criteria in src/lib/checklist/verificationMatrix.ts.

BEGIN TRANSACTION READ ONLY;

-- 1. Applied migration ledger (compare against the filenames in supabase/migrations)
SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version;

-- 2. Identity constraint
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid = 'public.jobs'::regclass AND conname = 'jobs_source_source_job_id_unique';

-- 3. Indexes on public.jobs and public.companies
SELECT tablename, indexname, indexdef FROM pg_indexes
WHERE schemaname = 'public' AND tablename IN ('jobs', 'companies') ORDER BY tablename, indexname;

-- 4. Columns of public.jobs
SELECT column_name, data_type, is_nullable FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'jobs' ORDER BY ordinal_position;

-- 5. Table sizes
SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) AS total, n_live_tup
FROM pg_stat_user_tables WHERE schemaname = 'public' ORDER BY pg_total_relation_size(relid) DESC LIMIT 20;

-- 6. Plans
EXPLAIN (ANALYZE, BUFFERS) SELECT id FROM public.jobs WHERE source = 'greenhouse' AND source_job_id = '0' LIMIT 1;
EXPLAIN (ANALYZE, BUFFERS) SELECT id FROM public.jobs WHERE is_active ORDER BY created_at DESC LIMIT 50;

ROLLBACK;
