-- ============================================================================
-- Migration: 20270102i_jobs_unstated_years_feed_idx.sql
-- STATUS: ALREADY APPLIED IN PRODUCTION - this file records it. A database built from the repo gets the same index here.
-- Record: node scripts/record-migration.cjs 20270102i_jobs_unstated_years_feed_idx.sql
--
-- The other half of the Experience bands' index (rows 398 and 579, 2 Jan 2027).
--
-- WHY. 20270102g serves the STATED side of a band read - the rows that carry experience_years_min or _max. A narrow band
-- such as 0-1 almost always comes back short on that side, so the same request steps the experience rung, and the rung's
-- clause is the exact complement: experience_years_min IS NULL AND experience_years_max IS NULL. No index served it, so
-- the read walked the country's rows in posted order and opened each one to test two columns. About three active rows in
-- four state no years, which is what made that walk the expensive half.
--
-- WHAT. The same order and the same country prefix as 20270102g, over the unstated rows instead. The two partial indexes
-- are disjoint by construction, so between them they cover every active row of a country that the bands can serve.
--
-- PRODUCTION EVIDENCE (2 Jan 2027). Built at 14:04:39Z, valid, 24.7 MB. The read it was built for went from 480.63 to
-- 26.15 on the same statement.
--
-- NOT COVERED. A reader with no country at all keeps today's plan: the order here starts with the country, the same as
-- 20270102g.
--
-- COST. A second index on a table that has about fifty. It holds about three quarters of the active rows, so it is the
-- larger of the pair; if pg_stat_user_indexes shows idx_scan = 0 for it after a week in which bands were read, drop it.
--
-- HOW TO APPLY. One statement per request, OUTSIDE a transaction block: CREATE INDEX CONCURRENTLY cannot run inside one.
-- Pick a time with no ingest run. A build that is cut off leaves an INVALID index under this name, and IF NOT EXISTS would
-- then skip it, so check first and drop an invalid one:
--   SELECT i.indisvalid, i.indisready FROM pg_index
--   WHERE i.indexrelid = to_regclass('public.jobs_active_unstated_years_feed_idx');
--
-- ROLLBACK
--   DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_unstated_years_feed_idx;
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_active_unstated_years_feed_idx
  ON public.jobs (country_code, posted_at DESC NULLS LAST, id DESC)
  WHERE is_active = true
    AND status = 'active'
    AND experience_years_min IS NULL
    AND experience_years_max IS NULL;
