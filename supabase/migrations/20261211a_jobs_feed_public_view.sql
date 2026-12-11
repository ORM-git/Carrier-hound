-- ==============================================================================
-- Migration: jobs_feed_public, an index-friendly read surface for the feed pool
-- Date: 2026-12-11
-- Owner approval (11 Dec, "Kardo yaar"): the feed pool read moves off public.jobs_public
-- onto a surface the planner can flatten, with nothing sensitive exposed.
--
-- Why a second view and not public.jobs: anon and authenticated have no SELECT on
-- public.jobs (REVOKE in 20261001_filter_upgrades + 20261010_lock_paid_jobs_data, RLS on,
-- only the jobs_service_role_access policy). Granting it back would expose company,
-- salary_min, salary_max, currency, salary_text, description and apply_url to anyone
-- holding the public anon key, outside the app. So the raw table stays closed.
--
-- Why jobs_public cannot serve this read: its target list is built from CASE expressions fed
-- by a CTE that is CROSS JOINed into the query, so Postgres cannot pull the view up into the
-- caller's query. The caller's ORDER BY lands above a Subquery Scan, and the ordered indexes
-- cannot supply it: the 1000-row feed pool becomes a Seq Scan of the table plus a Sort of the
-- same rows. (Production also measures a location ILIKE at ~10s through jobs_public against a
-- trigram bitmap scan on the base table; that one is a plan choice, not the pull-up barrier.)
--
-- This view is a plain projection of the columns the feed pool reads, with the same
-- is_active = true predicate. No CASE, no CTE, no sublink, so it is flattened into the base
-- relation and the caller's predicates and ORDER BY reach the base-table indexes directly.
-- location stays a plain column, which is what keeps idx_jobs_location_trgm usable.
--
-- Masking: there is nothing to mask here. Every sensitive column is absent from the view, so
-- anon cannot select it at all. The columns are exactly the ones the app already reads
-- through jobs_public today, plus the three the query filters on (status, is_active,
-- source_type), which jobs_public already exposes too.
--
-- public.jobs_public is NOT touched by this migration: same definition, same owner, same
-- grants. Every other reader keeps it.
--
-- PRE-CHECK (owner, before running): SELECT 1 FROM pg_views WHERE schemaname='public' AND
-- viewname='jobs_feed_public'; It must return nothing, because this file creates it. If it already
-- exists with a different definition, report that instead of running this file.
-- ==============================================================================

BEGIN;

-- 1. The read surface: the feed pool's select list, in that order, then the filter-only columns.
CREATE OR REPLACE VIEW public.jobs_feed_public AS
SELECT
  id,
  title,
  location,
  category,
  remote,
  remote_scope,
  remote_eligibility,
  country_code,
  job_type,
  verified,
  posted_at,
  created_at,
  first_seen_at,
  -- Filter columns only. The query applies .eq("is_active", true), .eq("status", 'active')
  -- and the visible-source predicate, so these three must exist on the view to be filtered on.
  status,
  is_active,
  source_type
FROM public.jobs
WHERE is_active = true;

GRANT SELECT ON public.jobs_feed_public TO anon, authenticated, service_role;

COMMIT;

-- ==============================================================================
-- 2. No index is added by this migration, on purpose.
--
--    The orderings this read uses are already served in production by three valid indexes:
--      ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC
--        -> jobs_active_match_covering_idx (179MB, predicate is_active AND status = 'active')
--        -> jobs_feed_order_idx (74MB, predicate status = 'active')
--      ORDER BY posted_at DESC NULLS LAST, id DESC
--        -> jobs_feed_covering_idx (203MB, predicate is_active AND status = 'active',
--           INCLUDE remote_eligibility, created_at, first_seen_at, source_type, country_code,
--           location, job_type, remote, remote_scope, title, category, salary_min)
--
--    None of those three exists in a migration file yet. That drift is tracked separately; it is
--    not fixed here. Do not add a fourth index for this read: the flattened view reuses the three
--    above, and a new one on a 2GB table cannot be built through the Management API (the 120s
--    statement cap kills a CONCURRENTLY build, and a plain build blocks ingest writes).
--
-- ==============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   REVOKE SELECT ON public.jobs_feed_public FROM anon, authenticated, service_role;
--   DROP VIEW IF EXISTS public.jobs_feed_public;
-- Then point src/lib/jobs/service.ts back at jobs_public. public.jobs_public itself is
-- untouched by this migration, so no view restore is needed.
-- ==============================================================================
