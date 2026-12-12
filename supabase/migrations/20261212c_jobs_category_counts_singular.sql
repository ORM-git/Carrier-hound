-- ============================================================================
-- Migration: the category list, counted by the database in one round trip (singular function)
--
-- 20261212a is already applied in production, so its body is not edited here: a migration that
-- changes after it has been applied is a past event being rewritten. This file carries the change
-- forward instead - it drops the plural job_category_counts, adds the partial index the aggregate
-- reads through, and creates the singular job_category_counts.
--
-- Run the CREATE INDEX CONCURRENTLY statement on its own, outside a transaction.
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
