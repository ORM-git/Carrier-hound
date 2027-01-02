-- ============================================================================
-- Migration: 20270102g_jobs_stated_years_feed_idx.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20270102g_jobs_stated_years_feed_idx
--
-- One index for the Experience bands on the feed (row 398).
--
-- WHY. /api/jobs/recommended?yearsBands=0-1 reads the newest 500 jobs of a country that state their years and overlap the
-- band. No index on public.jobs carries experience_years_min or experience_years_max, so Postgres walks the country's
-- jobs newest first and opens every row to look at its years. About one active row in four states any (25 Dec 2026), and
-- few of those reach down to 0-1, so the read opens many rows to keep one. When those pages are not in memory it
-- outlives the strict read's cap, and the reader gets the pool-timeout fallback. Measured on a served build, 29 Dec: the
-- first 0-1 read took 5.77 s and fell back, the next seven took 0.59-1.98 s.
--
-- WHAT. The same order the country read already uses, over only the rows that state years. Every band asks for those rows
-- first (STATES_YEARS in src/lib/jobs/yearsBands.ts), so this one index serves all five bands, and the predicate holds no
-- band number that a prepared statement could hide from the planner.
--
-- Pages read per query on a made-up 300,000-row table with that share of stated years (Postgres 16, local, 2 Jan 2027):
--   0-1, signed-in reader's country   12,657 -> 2,947      0-1, signed-out reader in India   21,046 -> 5,954
--   1-3, signed-in reader's country    6,275 -> 1,448      8+,  signed-in reader's country    2,052 ->   507
-- The ratio is the evidence, not the counts: production's own numbers come from the EXPLAIN before and after.
--
-- NOT COVERED. A reader with no country at all keeps today's plan: the order here starts with the country.
--
-- COST. One more index on a table that has about fifty. It is small: it holds about a quarter of the active rows. If
-- pg_stat_user_indexes shows idx_scan = 0 for it after a week in which bands were read, drop it.
--
-- HOW TO APPLY. One statement per request, OUTSIDE a transaction block: CREATE INDEX CONCURRENTLY cannot run inside one.
-- Pick a time with no ingest run. A build that is cut off leaves an INVALID index under this name, and IF NOT EXISTS would
-- then skip it, so check first and drop an invalid one:
--   SELECT i.indisvalid, i.indisready FROM pg_index i
--   WHERE i.indexrelid = to_regclass('public.jobs_active_stated_years_feed_idx');
--
-- ROLLBACK
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_stated_years_feed_idx;
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_stated_years_feed_idx
  ON public.jobs (country_code, posted_at DESC NULLS LAST, id DESC)
  WHERE is_active = true
    AND status = 'active'
    AND (experience_years_min IS NOT NULL OR experience_years_max IS NOT NULL);
