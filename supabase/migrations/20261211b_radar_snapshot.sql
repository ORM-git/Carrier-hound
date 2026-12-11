-- Radar snapshot: one SQL GROUP BY instead of 662 chunked pages.
--
-- Why this exists. The /api/radar rebuild used to page jobs_public 1,000 rows at a time against an exact count. That
-- read pulled all ~632k active rows into Node just to count them (measured 2026-12-11: 10,856 ms and 13,853 ms on a
-- warm cache, 24,955 ms cold), overran the route's 12s budget, and discarded the entire result if a single chunk
-- errored. The rebuild job has been failing with `canceling statement due to statement timeout` since 2026-12-10,
-- which is why the served aggregate was four days old and understated active jobs by ~36%.
--
-- radar_location_groups() returns the distinct (country_code, location, remote_scope, remote_eligibility) groups with
-- their total and verified counts as a single jsonb value: measured 95,192 groups, 4.4 MB, instead of 632k wide rows.
-- jsonb, not a rowset, because PostgREST caps a rowset at 1,000 rows and would truncate the aggregate silently.
--
-- The function carries its own statement_timeout because PostgREST runs as the authenticator role with a 15s limit and
-- this aggregate measures 10.9-13.9s. Do not remove that line without re-measuring.
--
-- City resolution is NOT done here. The city list is application data (src/lib/geo/cities), so the groups go to the
-- TypeScript that already owns that mapping.
--
-- Nothing here alters an existing object. radar_snapshot is new and separate from radar_aggregate_cache on purpose:
-- the previous writer keeps its own table, so reverting this is dropping two new objects and redeploying, not repairing
-- a table that something else is still writing to.

create table if not exists public.radar_snapshot (
  id smallint primary key default 1 check (id = 1),
  -- When the data was READ, not when the row was written. A rebuild that takes 25 seconds must report 25 seconds of age.
  captured_at timestamptz not null,
  total_active integer not null,
  total_verified integer not null,
  payload jsonb not null,
  written_at timestamptz not null default now()
);

comment on table public.radar_snapshot is
  'Single-row Radar aggregate snapshot (id = 1). Written at the end of an ingest run by scripts/refresh-radar-cache.ts and read by /api/radar. The route never rebuilds.';

alter table public.radar_snapshot enable row level security;
revoke all on public.radar_snapshot from public, anon, authenticated;
grant select, insert, update, delete on public.radar_snapshot to service_role;

create or replace function public.radar_location_groups()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(g), '[]'::jsonb)
  from (
    select j.country_code,
           j.location,
           j.remote_scope,
           j.remote_eligibility,
           count(*)::bigint as total_count,
           count(*) filter (where j.verified)::bigint as verified_count
    from public.jobs j
    where j.is_active = true
      and j.status = 'active'
      and (j.source_type is null or j.source_type <> 'jobspy')
    group by 1, 2, 3, 4
  ) g;
$$;

alter function public.radar_location_groups() set statement_timeout = '120s';

comment on function public.radar_location_groups() is
  'Grouped active-job counts for the Radar snapshot: (country_code, location, remote_scope, remote_eligibility) with total and verified counts, as one jsonb array. Exists so the Radar rebuild reads ~95k groups instead of 632k rows. City resolution stays in TypeScript. Do not convert this to a rowset: PostgREST would truncate it at 1,000 rows.';

revoke all on function public.radar_location_groups() from public;
grant execute on function public.radar_location_groups() to service_role;
