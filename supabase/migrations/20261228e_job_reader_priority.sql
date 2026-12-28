-- ============================================================================
-- Migration: 20261228e_job_reader_priority.sql
-- Purpose:   Record, as a migration, the reader-priority table and its refresh
--            function that are already live in production but exist in neither
--            the repo nor public.schema_migrations.
--
-- PROVENANCE, read this before reviewing:
--   This file was NOT recovered from an original migration. It was reconstructed
--   from the production catalog on 2026-12-28 10:30Z, by reading
--   information_schema.columns, pg_indexes, pg_constraint, pg_class and
--   pg_get_functiondef for the deployed objects. The definitions below are the
--   deployed definitions, copied rather than re-invented, so a database built
--   from this file matches production. There is no applied migration record for
--   it: public.schema_migrations has no row for this filename, which is the drift
--   this file closes. Its checksum therefore records what this file contains, not
--   what was applied.
--
-- What it is for: the reader-priority ordering for job rows that a reader has
--   actually been shown. Order is (clicks * 10 + impressions) over the last 30
--   days, then jobs.missing_count, then jobs.first_seen_at. This file materialises
--   only the first component, the reader score; missing_count and first_seen_at
--   stay on jobs and are applied by the consuming query, which is why the table
--   carries no column for them.
--
-- The number that justifies it: 5,319 active jobs a reader has actually been
--   shown still have no skills, against about 68 rows a day being filled, which
--   is 78 days of budget spent on rows someone looked at instead of whichever
--   rows have the most empty fields.
--
-- Deployed state as read on 2026-12-28 10:30Z: 11,487 rows, 1,448 kB total,
--   score index 120 kB, primary key 528 kB, RLS enabled, ACL postgres and
--   service_role only.
--
-- Known gap in the deployed function, recorded rather than changed: it upserts
--   rows inside the 30-day window and never deletes rows that fall out of it, so
--   the table grows monotonically and a job's score decays only when a later
--   refresh overwrites it. Fixing that is a separate card; this file reproduces
--   what production actually runs.
-- ============================================================================

create table if not exists public.job_reader_priority (
  job_id        uuid        not null,
  impressions   integer     not null default 0,
  clicks        integer     not null default 0,
  last_shown_at timestamptz,
  refreshed_at  timestamptz not null default now()
);

alter table public.job_reader_priority
  add constraint job_reader_priority_pkey primary key (job_id);

alter table public.job_reader_priority
  add constraint job_reader_priority_job_id_fkey
  foreign key (job_id) references public.jobs(id) on delete cascade;

create index if not exists job_reader_priority_score_idx
  on public.job_reader_priority ((((clicks * 10) + impressions)) desc);

alter table public.job_reader_priority enable row level security;

grant all on public.job_reader_priority to service_role;

create or replace function public.refresh_job_reader_priority(p_days integer default 30)
returns integer
language plpgsql
as $function$
declare
  v_rows int;
begin
  with imp as (
    select jid::uuid as job_id, count(*) as impressions, max(u.created_at) as last_shown_at
    from public.user_events u, lateral jsonb_array_elements_text(u.properties->'jobIds') as jid
    where u.event_type = 'feed_impression'
      and u.created_at > now() - make_interval(days => p_days)
    group by 1
  ), clk as (
    select (u.properties->>'jobId')::uuid as job_id, count(*) as clicks
    from public.user_events u
    where u.event_type = 'job_click'
      and u.created_at > now() - make_interval(days => p_days)
      and (u.properties->>'jobId') ~ '^[0-9a-f-]{36}$'
    group by 1
  ), merged as (
    select coalesce(i.job_id, c.job_id) as job_id,
           coalesce(i.impressions, 0) as impressions,
           coalesce(c.clicks, 0) as clicks,
           i.last_shown_at
    from imp i full outer join clk c on c.job_id = i.job_id
  )
  insert into public.job_reader_priority (job_id, impressions, clicks, last_shown_at, refreshed_at)
  select m.job_id, m.impressions, m.clicks, m.last_shown_at, now()
  from merged m join public.jobs j on j.id = m.job_id
  on conflict (job_id) do update
    set impressions = excluded.impressions,
        clicks = excluded.clicks,
        last_shown_at = greatest(public.job_reader_priority.last_shown_at, excluded.last_shown_at),
        refreshed_at = now();
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$function$;

revoke all on function public.refresh_job_reader_priority(integer) from public, anon, authenticated;
grant  execute on function public.refresh_job_reader_priority(integer) to service_role;
