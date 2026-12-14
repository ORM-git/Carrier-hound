-- SUPERSEDED 14 Dec 2026 (owner): no route calls this any more. Excluded skills are filtered in memory over the rows
-- the feed routes have already fetched (src/app/api/jobs/search/route.ts, src/app/api/jobs/recommended/route.ts), so
-- this function, its readiness flag and this migration are unnecessary. Kept for history and for the normalizer
-- fixture parity test; do not apply.
-- APPLIED (verified 12 Dec 2026: the live objects match this file part for part).
-- When, as tightly as Postgres allows: all four statements appear once each in pg_stat_statements, whose
-- window opens 8 Dec 10:02 UTC, executed as the postgres role, the CREATE INDEX CONCURRENTLY taking 16.7 s.
-- So it landed between 8 Dec 10:02 and 12 Dec 02:30 UTC. Postgres keeps no DDL timestamp; that window is the
-- tightest bound available. A re-run is a no-op (CREATE OR REPLACE, CREATE INDEX IF NOT EXISTS).
-- Owner-run. Performance redesign of jobs_without_excluded_skills (load finding 9 Dec:
-- plpgsql SETOF materializes the whole relation before PostgREST filters/limit, and per-row unnest +
-- advanced_skill_key over every skill element; cmtest1 shape 9.7s vs 3.3s without, pool-timeout empty feed).
-- Design (QA2 r403): (1) IMMUTABLE array wrapper so skills can be indexed, (2) GIN expression index,
-- (3) same RPC name, signature, return type, STABLE, SECURITY INVOKER and grants - but SQL-language, no SET
-- search_path (the body is fully schema-qualified, so it cannot be hijacked and PostgreSQL INLINES the function:
-- PostgREST's own WHERE/ORDER BY/LIMIT then apply directly, and the exclusion runs as a correlated NOT EXISTS
-- PK probe per candidate row). NULL/empty p_excluded is a no-op; NULL/empty-skills rows are ALWAYS kept; matching
-- uses the same advanced_skill_key normalization.
-- PGlite proof (100k synthetic rows incl. NULL/empty skills): PostgREST-shaped query
--   SELECT id, title, posted_at FROM jobs_without_excluded_skills(ARRAY['PHP'])
--   WHERE country_code='IN' AND job_type='full-time' ORDER BY posted_at DESC LIMIT 25
-- plan: Limit -> Nested Loop Anti Join -> Index Scan on jobs_posted (26 index probes for 25 rows)
--   -> Index Scan on jobs_pkey with advanced_skill_keys(skills) && keys; Execution Time 0.99ms
-- vs 1620ms for the 20261126c plpgsql body. Row sets EXCEPT-equal to the old body on 7 cases
-- (["PHP"], ["php"], ["Node.js"], rare key, two keys, NULL, empty). Plan shape proven; prod timing is not
-- promised until the POST-CHECK EXPLAIN ANALYZE runs on the real table.
-- NOTE (behavior change, disclosed): the plpgsql parameter RAISE validation is dropped (SQL language cannot
-- raise); shape/size validation lives in the API route (parseExcludedSkillParams: 400 on invalid, 50-item cap).
-- Invalid input through the API is impossible; direct SQL callers get normalization, never a broadened result.
-- PRE-CHECK: SELECT proname, prolang::regproc FROM pg_proc WHERE proname IN ('advanced_skill_key','advanced_skill_keys','jobs_without_excluded_skills');
--   expect advanced_skill_key + jobs_without_excluded_skills present (20261126c), advanced_skill_keys absent.
--   NOTE (12 Dec 2026): on this project all three are now present, because this migration is applied. The
--   expectation above is left as written for a fresh database; on this one, seeing all three means nothing
--   is missing, so go straight to the POST-CHECKs.

-- PART 0 (pre-step, owner checks): a failed CREATE INDEX CONCURRENTLY leaves an INVALID index that
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS would keep. Check and drop it before PART 2:
--   SELECT i.indisvalid FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
--     WHERE c.relname = 'jobs_skill_keys_gin' AND c.relnamespace = 'public'::regnamespace;
--   -- 0 rows: nothing to do. 1 row, indisvalid = true: skip PART 2. 1 row, indisvalid = false: run
--   --   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_skill_keys_gin;   -- alone, outside any transaction
--   -- then continue with PART 2.

-- PART 1 of 3 (one transaction):
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE OR REPLACE FUNCTION public.advanced_skill_keys(p_values text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_values IS NULL THEN NULL ELSE
    (SELECT pg_catalog.array_agg(DISTINCT public.advanced_skill_key(v)) FROM pg_catalog.unnest(p_values) AS x(v)) END;
$$;
REVOKE ALL ON FUNCTION public.advanced_skill_keys(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advanced_skill_keys(text[]) TO service_role;
COMMIT;

-- PART 2 of 3 (run ALONE, outside any transaction; typically minutes on ~500k rows, no table lock):
CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_skill_keys_gin
  ON public.jobs USING GIN ((public.advanced_skill_keys(skills)));

-- PART 3 of 3 (one transaction). No SET search_path here: that clause blocks inlining; every name in the
-- body is schema-qualified (public / pg_catalog), so the caller's search_path cannot redirect anything.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE OR REPLACE FUNCTION public.jobs_without_excluded_skills(p_excluded text[])
RETURNS SETOF public.jobs LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT j.* FROM public.jobs j
  WHERE j.status='active' AND j.is_active=true AND (j.source_type IS NULL OR j.source_type<>'jobspy')
  AND NOT EXISTS (
    SELECT 1 FROM public.jobs x
    WHERE x.id = j.id
    AND public.advanced_skill_keys(x.skills) &&
      (SELECT pg_catalog.array_agg(DISTINCT public.advanced_skill_key(v))
         FROM pg_catalog.unnest(p_excluded) AS x2(v))
  );
$$;
REVOKE ALL ON FUNCTION public.jobs_without_excluded_skills(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jobs_without_excluded_skills(text[]) TO service_role;
COMMIT;

-- POST-CHECK 1: SELECT p.proname, l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
--   WHERE p.proname='jobs_without_excluded_skills';  -- expect lanname = sql
-- POST-CHECK 2: SELECT i.indisvalid FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
--   WHERE c.relname = 'jobs_skill_keys_gin';  -- expect 1 row, indisvalid = true
-- POST-CHECK 3 (the PostgREST-shaped query, NOT the bare function):
--   EXPLAIN (ANALYZE, TIMING OFF)
--   SELECT j.id, j.title, j.posted_at FROM public.jobs_without_excluded_skills(ARRAY['PHP']) j
--   WHERE j.country_code='IN' AND j.job_type='full-time' ORDER BY j.posted_at DESC NULLS LAST, j.id DESC LIMIT 25;
--   NULLS LAST is required, and it is what the product sends: both API routes order with
--   .order("posted_at", { ascending: false, nullsFirst: false }) (src/app/api/jobs/search/route.ts lines 839,
--   849, 856, 863; src/app/api/jobs/recommended/route.ts lines 639, 772). Without it, ORDER BY posted_at DESC
--   means NULLS FIRST, and about 202,573 jobs have posted_at NULL (measured 12 Dec 2026 08:45 IST). Those rows
--   sit at the head of idx_jobs_active_posted_at_desc (posted_at DESC, WHERE is_active), so the plan walks the
--   whole NULL block: 196,265 index entries read, 194,500 rows removed by filter, 2,647 ms, and the shape is
--   Limit -> Incremental Sort -> Nested Loop Anti Join, which is NOT the shape below. The index this migration
--   depends on, jobs_active_country_type_posted_idx, is (country_code, job_type, posted_at DESC NULLS LAST,
--   id DESC) and cannot satisfy a NULLS FIRST ordering, so the planner will not choose it for that shape.
--   expect: Limit -> Nested Loop Anti Join -> Index Scan on jobs_active_country_type_posted_idx (25 index
--   probes for 25 rows, no Function Scan, no sort at all). Measured with NULLS LAST on 12 Dec 2026: 14.0 ms
--   against 2,647 ms for the NULLS FIRST shape. If the plan is not this, keep the flag OFF and report.

-- ROLLBACK (flag stays OFF while rolling back). Step 1 (one transaction, restores the 20261126c body exactly):
-- BEGIN;
-- SET LOCAL lock_timeout = '3s';
-- CREATE OR REPLACE FUNCTION public.jobs_without_excluded_skills(p_excluded text[])
-- RETURNS SETOF public.jobs LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
-- DECLARE keys text[];
-- BEGIN
--   IF p_excluded IS NOT NULL AND (
--     pg_catalog.cardinality(p_excluded)>50 OR pg_catalog.array_ndims(p_excluded)>1
--     OR pg_catalog.array_lower(p_excluded,1) IS DISTINCT FROM 1 AND pg_catalog.cardinality(p_excluded)>0
--   ) THEN
--     RAISE EXCEPTION 'invalid excluded skill list' USING ERRCODE='22023';
--   END IF;
--   IF EXISTS(SELECT 1 FROM pg_catalog.unnest(p_excluded) AS x(value)
--     WHERE value IS NULL OR pg_catalog.char_length(value)>100 OR public.advanced_skill_key(value)='') THEN
--     RAISE EXCEPTION 'invalid excluded skill item' USING ERRCODE='22023';
--   END IF;
--   SELECT pg_catalog.array_agg(DISTINCT public.advanced_skill_key(value)) INTO keys
--     FROM pg_catalog.unnest(p_excluded) AS x(value);
--   RETURN QUERY SELECT j.* FROM public.jobs j
--     WHERE j.status='active' AND j.is_active=true AND (j.source_type IS NULL OR j.source_type<>'jobspy')
--     AND NOT EXISTS(SELECT 1 FROM pg_catalog.unnest(j.skills) AS skill(value)
--       WHERE public.advanced_skill_key(value)=ANY(keys));
-- END $$;
-- REVOKE ALL ON FUNCTION public.jobs_without_excluded_skills(text[]) FROM PUBLIC, anon, authenticated;
-- GRANT EXECUTE ON FUNCTION public.jobs_without_excluded_skills(text[]) TO service_role;
-- COMMIT;
-- Step 2 (alone): DROP INDEX CONCURRENTLY IF EXISTS public.jobs_skill_keys_gin;
-- Step 3 (one transaction): BEGIN; SET LOCAL lock_timeout = '3s';
--   DROP FUNCTION IF EXISTS public.advanced_skill_keys(text[]); COMMIT;

