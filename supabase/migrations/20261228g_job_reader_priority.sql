-- Renumbered on 28 Dec 2026 from 20261228e: main took 20261228e for 20261228e_job_reader_priority.sql (a record of the same live table, not this change) while this branch was open, and two
-- migrations cannot share a prefix. The content is unchanged; only the name moved, and the order this
-- file has to keep against its neighbours is preserved (c -> f -> g -> h).
-- The enrichment queue orders by missing_count desc, then first_seen_at: it spends a scarce budget on whichever rows
-- have the most empty fields, which has nothing to do with what a reader opens. user_events already records what was
-- served (feed_impression carries properties.jobIds) and what was clicked (job_click carries properties.jobId), so the
-- honest priority is computable rather than invented.
--
-- The table is derived entirely from user_events: dropping it loses nothing and a refresh is one aggregate over the
-- last 30 days, not a per-claim join against a large event table.

create table if not exists public.job_reader_priority (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  impressions int not null default 0,
  clicks int not null default 0,
  last_shown_at timestamptz,
  refreshed_at timestamptz not null default now()
);
create index if not exists job_reader_priority_score_idx on public.job_reader_priority ((clicks * 10 + impressions) desc);

alter table public.job_reader_priority enable row level security;
revoke all on table public.job_reader_priority from anon, authenticated;
grant select, insert, update, delete on table public.job_reader_priority to service_role;

create or replace function public.refresh_job_reader_priority(p_days int default 30)
returns int
language plpgsql
as $fn$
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
$fn$;

revoke execute on function public.refresh_job_reader_priority(int) from public;
revoke execute on function public.refresh_job_reader_priority(int) from anon, authenticated;
grant execute on function public.refresh_job_reader_priority(int) to service_role;

-- ROLLBACK (run manually, in order)
--   drop function if exists public.refresh_job_reader_priority(int);
--   drop table if exists public.job_reader_priority;
--   NOTE: the table is derived entirely from user_events, so dropping it loses no source data; a re-apply rebuilds it
--   with one refresh.
