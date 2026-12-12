-- The category list, counted by the database under the caller's own filters.
--
-- Owner report, 12 Dec: the drawer offered 18 categories, none of them Data, while the feed's top card was tagged
-- Data. A list built by hand drifts from the data it is supposed to describe; this function makes the data the list.
--
-- The visibility rules mirror the feed's (src/lib/jobs/sourcePolicy.ts VISIBLE_SOURCE_FILTER, and the feed's own
-- is_active/status pair), so a category appears exactly when the feed can return jobs for it.
create or replace function public.jobs_category_counts(
  p_country_code text default null,
  p_job_type text default null
)
returns table (category text, n bigint)
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(nullif(trim(lower(j.category)), ''), 'other') as category,
         count(*)::bigint as n
  from public.jobs_public j
  where j.is_active
    and j.status = 'active'
    and (j.source_type is null or j.source_type <> 'jobspy')
    and (p_country_code is null or p_country_code = '' or p_country_code = 'all'
         or upper(j.country_code) = upper(p_country_code))
    and (p_job_type is null or p_job_type = '' or p_job_type = 'all'
         or lower(j.job_type) = lower(p_job_type))
  group by 1
  order by 2 desc;
$$;

grant execute on function public.jobs_category_counts(text, text) to anon, authenticated, service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.jobs_category_counts(text, text);
-- The function holds no data and nothing depends on it: dropping it returns the caller to whatever
-- the category list was built from before, which was a hand-kept list in the client. No rows to restore.
