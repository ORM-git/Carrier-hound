-- Which jobs did the site actually serve?
--
-- Measured 22 Dec 2026: page_views holds 1,000 to 3,000 views a day, all of them list pages, and job detail opens
-- number five distinct jobs in ten days. So "every shown job has all details filled" could not be measured at all: a
-- list page records its URL, never the ids it rendered. Extraction driven by being shown is impossible without this.
--
-- One write per rendered page. The fan-out into a per-job first-seen row is done by the trigger, so the application
-- stays at one insert and never has to reason about conflicts.
--
-- Additive only: two new tables, one trigger, no change to any existing table or row.

create table if not exists public.served_jobs (
  id bigserial primary key,
  job_ids uuid[] not null,
  surface text not null default 'feed',
  user_id uuid,
  anonymous_id text,
  path text,
  served_at timestamptz not null default now(),
  constraint served_jobs_batch_size check (array_length(job_ids, 1) between 1 and 200)
);

comment on table public.served_jobs is
  'One row per rendered job list: the ids that page served. Raw log; job_served is the per-job rollup.';

create index if not exists served_jobs_served_at_idx on public.served_jobs (served_at desc);
create index if not exists served_jobs_job_ids_idx on public.served_jobs using gin (job_ids);

create table if not exists public.job_served (
  job_id uuid primary key,
  first_served_at timestamptz not null,
  last_served_at timestamptz not null,
  times_served integer not null default 1,
  constraint job_served_times_positive check (times_served > 0)
);

comment on table public.job_served is
  'Per job: when it was first served and how often. The extraction trigger reads first_served_at.';

create index if not exists job_served_first_served_at_idx on public.job_served (first_served_at);

create or replace function public.record_served_jobs() returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.job_served (job_id, first_served_at, last_served_at, times_served)
  select distinct j, new.served_at, new.served_at, 1
  from unnest(new.job_ids) as j
  on conflict (job_id) do update
    set last_served_at = greatest(public.job_served.last_served_at, excluded.last_served_at),
        times_served = public.job_served.times_served + 1;
  return null;
end;
$$;

-- A trigger function cannot be called through PostgREST, but Postgres still grants EXECUTE on a new function to
-- PUBLIC by default, and the repository's grant check does not distinguish a trigger from a callable. Revoke it
-- explicitly so every function a migration creates is service-role only (see sql/004_function_grants.sql).
revoke execute on function public.record_served_jobs() from public, anon, authenticated;

drop trigger if exists served_jobs_fanout on public.served_jobs;
create trigger served_jobs_fanout
  after insert on public.served_jobs
  for each row execute function public.record_served_jobs();

-- No policies: the anon and authenticated roles get nothing. The feed writes with the service role, and the worker
-- reads the same way. A served-jobs log is not something a reader should be able to enumerate.
alter table public.served_jobs enable row level security;
alter table public.job_served enable row level security;

-- The extraction trigger, in the shape the worker already claims with: jobs served before they were extracted,
-- most recently served first, so a reader is never behind a row nobody opened.
create or replace view public.job_served_unextracted as
  select s.job_id, s.first_served_at, s.last_served_at, s.times_served
  from public.job_served s
  left join public.job_enrichment e
    on e.job_id = s.job_id and e.field_group = 'job-extraction-v1' and e.status = 'ok'
  where e.job_id is null;
