-- 20261230h_job_pool_location_trgm.sql
--
-- The trigram index the pool read needs on `location`, recorded so a database built from this repository has it.
--
-- Why this file exists at all
-- ---------------------------
-- The index was created directly in production on 30 Dec 2026, minutes after `20261225d` built `public.job_pool`, by
-- the SQL lane while the table was still empty and the pool read path was being designed: the no-city arm of the place
-- filter matches on location text, and without a trigram index that arm walks `job_pool_no_city_posted_idx` and
-- filters the text afterwards. Slower, not absent - the btree is what it falls back to, and it is the wrong index for
-- a text match. It was safe to build the trigram then and only then: the table had zero rows, so the build was instant
-- and locked nothing anyone was waiting on.
--
-- What was missing was the file. Production would have the index and a rebuilt environment would not, which is the
-- same shape as the other drift this week: correct in production, absent from the tree. This file is the record.
--
-- Against production this file is a no-op
-- ---------------------------------------
-- `IF NOT EXISTS` on the name, and the name is the one production already carries (`idx_job_pool_location_trgm`,
-- GIN on `location gin_trgm_ops`). Applying it to production creates nothing and changes no index.
--
-- Do not apply this while a backfill or an ingest run is writing
-- -------------------------------------------------------------
-- "No-op" describes the effect, not the locking. Postgres takes the table lock before it checks the name, so
-- `CREATE INDEX IF NOT EXISTS` against an index that already exists still waits for an open write transaction to
-- clear, and blocks new ones while it waits. Observed locally: it sat behind an open insert until lock timeout. Apply
-- it at a quiet moment - between an ingest run and the backfill, never during either - and expect a lock, not an
-- instant return.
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
