-- Row 78 persistence, step 2 (verify, READ-ONLY). Run after the apply step. No data is changed.

-- 1) Columns and nullability (expect exactly these 13 rows).
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'job_fetch_evidence'
ORDER BY ordinal_position;

-- 2) The board-recent index exists and is valid (expect 1 row, indisvalid = true).
SELECT c.relname, i.indisvalid
FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
WHERE c.relname = 'job_fetch_evidence_board_recent_idx';

-- 3) RLS is on (expect relrowsecurity = true), and no policies exist (service-role-only access).
SELECT c.relname, c.relrowsecurity,
       (SELECT count(*) FROM pg_policies pol WHERE pol.tablename = c.relname AND pol.schemaname = 'public') AS policy_count
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = 'job_fetch_evidence';

-- 4) The write function exists, is SECURITY DEFINER, and only service_role can execute it
--    (expect prosecdef = true; acl shows service_role=X and nothing for anon/authenticated).
SELECT p.proname, p.prosecdef, p.proacl
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'record_job_fetch_evidence';

-- 5) Row count so far (expect 0 right after applying; grows once the wired pipelines run).
SELECT count(*) AS evidence_rows FROM public.job_fetch_evidence;
