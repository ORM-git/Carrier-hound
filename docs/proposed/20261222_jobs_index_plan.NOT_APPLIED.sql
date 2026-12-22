-- STATUS: NOT APPLIED. Needs the owner's OK and the output of 20261222_jobs_index_check.READONLY.sql first.
--
-- Why: ingest re-stamps last_seen_at on every unchanged job. last_seen_at is an indexed column, so Postgres cannot use
-- its cheap in-page (HOT) update and writes a new entry into every index instead. Removing spare indexes makes that
-- somewhat cheaper; removing last_seen_at from the indexes stops it. BRIN is the one index type that does not block
-- HOT updates (PostgreSQL 16+, https://www.postgresql.org/docs/current/storage-hot.html).
--
-- Measured LOCALLY (PostgreSQL 16, 150,000 synthetic rows, 41 repo-known indexes, 50-row heartbeats, VACUUM between
-- passes over the same 10,000 rows). Ratios carry over; absolute numbers do not.
--                                                  HOT     ms per 50 rows   WAL per row
--   today                                          0%      13.5 - 16.7      26 - 27 kB
--   11 indexes dropped, last_seen_at still indexed 0%      13.0             22.5 kB     (separate run, 18-25 before)
--   this plan, pass 1                              27%     9.6              21.1 kB
--   this plan, pass 4                              67%     5.7              14.5 kB
--   this plan, pass 6                              98%     2.0              4.6 kB
-- Production is far slower per row: about 95 ms per heartbeaten row in three ingest logs of 22 Dec (write_ms over rows,
-- so it includes lookups and waits), against 0.3 ms locally with everything in memory. Expect the same direction there,
-- not the same ratio, and measure after each step.
-- The gain arrives over several ingest runs, as autovacuum frees room in each page. No table rewrite is needed.
--
-- It is all or nothing: if production has ANY other index with blocks_cheap_updates = true, add it to step 2 first.
--
-- Before step 2, change src/lib/admin/adminOps.ts searchJobs, which sorts by last_seen_at and is the one reader of
-- jobs_last_seen_at_idx in the app. Without that change the admin job search sorts the whole table.
--
-- How to run: each statement alone, outside a transaction, while no ingest is running. A failed CONCURRENTLY build
-- leaves an INVALID index behind; drop it before retrying.

-- STEP 1: build the replacements. Nothing is removed yet.
CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_last_seen_at_brin_idx
  ON public.jobs USING brin (last_seen_at);

-- Only if the check lists jobs_active_list_covering_idx: the same index without last_seen_at.
CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_list_covering_v2_idx
  ON public.jobs (first_seen_at DESC, id DESC)
  INCLUDE (is_active, title, company, location, remote, remote_scope, job_type, salary_text,
           posted_at, category, country, country_code, apply_url)
  WHERE status = 'active';

-- Leaves room in NEW pages for in-page updates. Instant, rewrites nothing.
ALTER TABLE public.jobs SET (fillfactor = 85);

-- STEP 2: remove the indexes that block cheap updates.
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_last_seen_at_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_list_covering_idx;

-- STEP 3, only after the check confirms the kept twin exists and is valid: exact duplicates.
--   jobs_title_trgm_idx                        duplicates idx_jobs_title_trgm
--   idx_jobs_source_vendor_source_job_id_uniq  duplicates jobs_source_source_job_id_unique
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_title_trgm_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_source_vendor_source_job_id_uniq;

-- STEP 4: indexes with times_used = 0 over at least two weeks. Named from the check's output, never from here.

-- ROLLBACK, each alone:
--   CREATE INDEX CONCURRENTLY jobs_last_seen_at_idx ON public.jobs (last_seen_at);
--   CREATE INDEX CONCURRENTLY jobs_active_list_covering_idx ... (supabase/migrations/20261106n_covering_index_jobs_list.sql)
--   CREATE INDEX CONCURRENTLY jobs_title_trgm_idx ON public.jobs USING gin (title gin_trgm_ops);
--   CREATE UNIQUE INDEX CONCURRENTLY idx_jobs_source_vendor_source_job_id_uniq ON public.jobs (source, source_job_id)
--     WHERE source IS NOT NULL AND source_job_id IS NOT NULL;
--   ALTER TABLE public.jobs RESET (fillfactor);
--   DROP INDEX CONCURRENTLY public.jobs_last_seen_at_brin_idx;
--   DROP INDEX CONCURRENTLY public.jobs_active_list_covering_v2_idx;
