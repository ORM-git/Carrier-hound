-- ============================================================================
-- Migration: the Radar refresh reads the corpus as location groups, not row by row
--
-- The 3-hourly refresh pulled every active job out of jobs_public through PostgREST in pages of 1,000.
-- That is 668 round trips for 667k rows, and because the pages were cut with OFFSET, page N made the
-- database walk and discard N*1000 rows first: measured on production, a page at offset 600,000 took
-- 25 s against a 15 s statement timeout, which is how the refresh died part way through.
--
-- The city resolution in src/lib/geo/cities.ts reads exactly four fields: location, country_code,
-- remote_scope, remote_eligibility. Grouping by those four in the database collapses 667,205 active
-- jobs to 101,189 rows (measured: 2,845 ms, one statement), and resolving each group once and
-- multiplying by its count gives the identical payload.
--
-- Read-only aggregate. No trigger, no counter table, no ingest change, no index: nothing is added to
-- any write path. It exists so the refresh can run often enough to be current.
--
-- ROLLBACK (manual): DROP FUNCTION IF EXISTS public.radar_location_groups();
-- ============================================================================

CREATE OR REPLACE FUNCTION public.radar_location_groups()
RETURNS TABLE (
  location text,
  country_code text,
  remote_scope text,
  remote_eligibility text,
  total bigint,
  verified bigint
)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT j.location,
         j.country_code::text,
         j.remote_scope,
         j.remote_eligibility,
         count(*)::bigint AS total,
         count(*) FILTER (WHERE j.verified)::bigint AS verified
  FROM public.jobs j
  WHERE j.is_active = true
    AND j.status = 'active'
    AND (j.source_type IS NULL OR j.source_type <> 'jobspy')
  GROUP BY 1, 2, 3, 4;
$function$;

-- Reads unmasked job rows, so only the service role may call it; nothing anon or signed-in can reach.
REVOKE ALL ON FUNCTION public.radar_location_groups() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.radar_location_groups() TO service_role;
