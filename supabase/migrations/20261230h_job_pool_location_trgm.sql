-- 20261230h_job_pool_location_trgm.sql
--
-- The trigram index the pool read needs on `location`, recorded so a database built from this repository has it.
--
-- Why this file exists at all
-- ---------------------------
-- The index was created directly in production on 30 Dec 2026 (21:2x IST) by the SQL lane while `public.job_pool`
-- was still empty and the pool read path was being designed: the no-city arm of the place filter matches on location
-- text, and without a trigram index that arm is a sequential scan of the narrow table. It was safe to build then and
-- only then - the table had zero rows, so the build was instant and locked nothing anyone was waiting on.
--
-- What was missing was the file. Production would have the index and a rebuilt environment would not, which is the
-- same shape as the other drift this week: correct in production, absent from the tree. This file is the record.
--
-- Against production this file is a no-op
-- ---------------------------------------
-- `IF NOT EXISTS` on the name, and the name is the one production already carries (`idx_job_pool_location_trgm`,
-- GIN on `location gin_trgm_ops`). Applying it to production changes nothing and writes no index.
--
-- Why not CONCURRENTLY
-- --------------------
-- In a fresh environment this runs right after `20261225d` builds `public.job_pool`, which is empty until the trigger
-- and the backfill fill it, so a plain build takes no lock worth avoiding and cannot leave an INVALID index behind.
-- CONCURRENTLY is for a table that is being written while the index is built; nothing writes this one at build time.
-- (The repo's lock-safety guard is about `public.jobs`, which this file does not touch.)
--
-- pg_trgm is created by `20261001_filter_upgrades.sql` and again by `20261106k_autocomplete_pg_trgm.sql`, both earlier
-- than this file. The line is repeated here only so this file cannot fail on a build that reorders or skips them.

create extension if not exists pg_trgm;

create index if not exists idx_job_pool_location_trgm
  on public.job_pool using gin (location gin_trgm_ops);

-- ROLLBACK (one autocommit statement, outside a transaction):
--   DROP INDEX IF EXISTS public.idx_job_pool_location_trgm;
-- Nothing references the index by name; the planner stops choosing it. Dropping it costs the no-city arm its index
-- and leaves every read correct, only slower.
