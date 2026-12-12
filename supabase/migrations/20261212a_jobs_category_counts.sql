-- The category list, counted by the database under the caller's own filters.
--
-- Owner report, 12 Dec: the drawer offered 18 categories, none of them Data, while the feed's top card was tagged
-- Data. A list built by hand drifts from the data it is supposed to describe; this function makes the data the list.
--
-- Why a function and not a scan in the route: PostgREST caps a response at 1,000 rows without an error, so the route's
-- first version counted 1,000 rows and described them as the corpus - live answered with two categories, one of them
-- empty. Paging the scan made the numbers honest and still read 60,000 rows across 60 requests on every cold load,
-- against a corpus around 400,000, so every number stayed a floor. A group-by is exact by construction, in one round
-- trip, and the counts cannot drift from the set they describe.
--
-- The visibility rules mirror the feed's (src/lib/jobs/sourcePolicy.ts VISIBLE_SOURCE_FILTER, and the feed's own
-- is_active/status pair), so a category appears exactly when the feed can return jobs for it.
--
-- Returns (category, job_count, total_jobs). total_jobs is the sum across every group, so the caller gets the
-- distribution and its total from one call and can check that the parts add up. There is no truncation flag on
-- purpose: a group-by over the filtered set cannot be short, and a flag that can only ever be false invites the
-- caller to stop checking.

-- The return type changes from (category, n) to (category, job_count, total_jobs), and `create or replace` cannot
-- change a return type. Dropping first keeps this migration runnable whether or not the earlier shape was applied.
drop function if exists public.job_category_counts(text, text);

create or replace function public.job_category_counts(
  p_country_code text default null,
  p_job_type text default null
)
returns table (category text, job_count bigint, total_jobs bigint)
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(nullif(trim(lower(j.category)), ''), 'other') as category,
         count(*)::bigint as job_count,
         sum(count(*)) over ()::bigint as total_jobs
  from public.jobs_public j
  where j.is_active
    and j.status = 'active'
    and (j.source_type is null or j.source_type <> 'jobspy')
    and (p_country_code is null or p_country_code = '' or lower(p_country_code) = 'all'
         or upper(j.country_code) = upper(p_country_code))
    and (p_job_type is null or p_job_type = '' or lower(p_job_type) = 'all'
         or lower(j.job_type) = lower(p_job_type))
  group by 1;
$$;

grant execute on function public.job_category_counts(text, text) to anon, authenticated, service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.job_category_counts(text, text);
-- The function holds no data and nothing depends on it: dropping it returns the caller to the route's marked
-- fallback scan, which answers with approximate:true. No rows to restore.
