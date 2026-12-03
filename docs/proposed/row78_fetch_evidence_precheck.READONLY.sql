-- Row 78 persistence, step 0 (pre-check, READ-ONLY). Run first. Expected state: all three checks report ABSENT.
-- If any check reports PRESENT, stop and send the rows; the apply step is written for a fresh create.

-- 1) Table should not exist yet.
SELECT c.relname AS object, 'table' AS kind
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = 'job_fetch_evidence' AND c.relkind = 'r';

-- 2) Write function should not exist yet.
SELECT p.proname AS object, 'function' AS kind
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'record_job_fetch_evidence';

-- 3) Indexes should not exist yet.
SELECT indexname AS object, 'index' AS kind
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'job_fetch_evidence';
