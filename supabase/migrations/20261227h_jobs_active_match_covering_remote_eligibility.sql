-- ============================================================================
-- Add remote_eligibility to the covering index behind public.radar_location_groups()
--
-- Why: radar_location_groups() groups active jobs by
--   (country_code, location, remote_scope, remote_eligibility).
-- The existing partial covering index
--   jobs_active_match_covering_idx (verified DESC, posted_at DESC NULLS LAST, id DESC)
--   INCLUDE (source_type, country_code, location, job_type, remote, remote_scope,
--            title, category, salary_min)
--   WHERE (is_active = true AND status = 'active')
-- carries three of those four columns and not the fourth, so the planner cannot
-- answer the aggregate from the index. Measured 27 Dec 2026, EXPLAIN without
-- ANALYZE: "Index Scan using jobs_active_match_covering_idx on jobs (rows=598,573)",
-- i.e. a heap fetch per matching row from a 2.2 GB table to read one column, on a
-- query with a mean of 18,645.6 ms over 163 calls (5.68% of all database execution
-- time in the 3.08 days since stats_reset 2026-12-24T00:40:38.79969Z).
--
-- Scope: the index is rebuilt under a new name, not redefined in place. The
-- predicate, the key order and every existing included column are unchanged, and
-- remote_eligibility is appended to the INCLUDE list. The old index keeps serving
-- every query it serves today until it is dropped, in a separate migration, after
-- this one is valid and the radar plan has been confirmed on it.
--
-- Build cost: CONCURRENTLY avoids the plain CREATE INDEX write-blocking lock, but
-- needs two scans and can wait for existing transactions. It is not lock-free. This
-- file contains one executable statement. Do not combine it with other migrations in
-- one SQL-editor batch, and do not use psql --single-transaction/-1.
-- A cancelled or failed concurrent build leaves an INVALID index under this name.
-- IF NOT EXISTS does not repair that state: inspect pg_index.indisvalid first, then
-- DROP INDEX CONCURRENTLY and retry as separate statements.
--
-- Verification after apply (all three must hold before the drop migration is used):
--   1. select indisvalid from pg_index where indexrelid =
--        'public.jobs_active_match_covering_remote_eligibility_idx'::regclass;   -- t
--   2. explain (no analyze) the radar aggregate and confirm the plan line reads
--        "Index Only Scan using jobs_active_match_covering_remote_eligibility_idx";
--   3. radar refresh mean and IO/DataFileRead count on queryid -7024060434389469473
--      compared against the before-figures (mean 18,645.6 ms over 163 calls) on
--      comparable load.
--
-- Rollback: DROP INDEX CONCURRENTLY IF EXISTS
--   public.jobs_active_match_covering_remote_eligibility_idx;
-- References: https://www.postgresql.org/docs/current/sql-createindex.html
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_match_covering_remote_eligibility_idx
  ON public.jobs USING btree (verified DESC, posted_at DESC NULLS LAST, id DESC)
  INCLUDE (
    source_type,
    country_code,
    location,
    job_type,
    remote,
    remote_scope,
    title,
    category,
    salary_min,
    remote_eligibility
  )
  WHERE ((is_active = true) AND (status = 'active'::text));
