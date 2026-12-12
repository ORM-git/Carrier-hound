-- ============================================================================
-- Migration: the category list, counted by the database in one round trip
--
-- Owner report, 12 Dec: the drawer offered 18 categories, none of them Data, while the feed's top card was
-- tagged Data. The list was built by paging rows through PostgREST, which silently caps a response at
-- 1,000 rows, so a 60,000-row request came back as 1,000 and the counts were floors, not counts.
--
-- This replaces that with one aggregate: one row per category, the count for each, and the total of the
-- whole filtered set in the same window, so the caller can check the parts add up.
--
-- Visibility mirrors the feed exactly (src/lib/jobs/sourcePolicy.ts VISIBLE_SOURCE_FILTER and the feed's
-- own is_active/status pair), so a category appears exactly when the feed can return jobs for it.
--
-- SECURITY DEFINER is required, not decorative: anon holds no SELECT on public.jobs and RLS is on, so an
-- invoker-rights function returns nothing to a guest. It returns aggregates only, never rows.
--
-- Why plpgsql with a built statement instead of one SQL body: a SECURITY DEFINER function with a SET clause
-- is never inlined, so a single body is planned once with the parameters unknown and the country filter
-- becomes an OR the planner cannot index. Building the statement means each call is planned with the filter
-- as a literal. Measured on production: the country-narrowed call went from 906 ms / 597k buffer reads to
-- 50 ms / 5k; the unfiltered call from 985 ms to 531 ms.
--
-- This file used to define public.jobs_category_counts(text, text) returning (category, n). That name is
-- dropped here rather than kept beside this one: one function, one source of truth.
--
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP FUNCTION IF EXISTS public.job_category_counts(text, text);
--   DROP INDEX IF EXISTS public.idx_jobs_active_country_category;
-- The function holds no data and nothing depends on it: dropping it returns the caller to whatever the
-- category list was built from before, which was a client-side count. No rows to restore.
-- ============================================================================

drop function if exists public.jobs_category_counts(text, text);

-- The index that makes the country-narrowed call index-only: 23 MB, partial to active rows, and the only
-- thing this change adds to the write path (one more index to maintain per job insert or update).
-- CREATE INDEX CONCURRENTLY cannot run inside a transaction block, so run this statement on its own.
create index concurrently if not exists idx_jobs_active_country_category
  on public.jobs (country_code, category)
  include (source_type)
  where (is_active and status = 'active');

create or replace function public.job_category_counts(
  p_country_code text default null,
  p_job_type text default null
)
returns table (category text, job_count bigint, total_jobs bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_country text := nullif(upper(btrim(coalesce(p_country_code, ''))), '');
  v_job_type text := nullif(lower(btrim(coalesce(p_job_type, ''))), '');
  v_sql text;
begin
  -- 'all' and an empty string both mean "no narrowing", the same as null.
  if v_country = 'ALL' then v_country := null; end if;
  if v_job_type = 'ALL' then v_job_type := null; end if;

  v_sql := $q$
    select coalesce(nullif(trim(lower(j.category)), ''), 'other') as category,
           count(*)::bigint as job_count,
           sum(count(*)) over ()::bigint as total_jobs
    from public.jobs j
    where j.is_active
      and j.status = 'active'
      and (j.source_type is null or j.source_type <> 'jobspy')
  $q$;
  if v_country is not null then
    v_sql := v_sql || format(' and j.country_code = %L', v_country);
  end if;
  if v_job_type is not null then
    v_sql := v_sql || format(' and lower(j.job_type) = %L', v_job_type);
  end if;
  v_sql := v_sql || ' group by 1';

  return query execute v_sql;
end
$$;

grant execute on function public.job_category_counts(text, text) to anon, authenticated, service_role;
