-- 20261212a_job_enrichment.sql
-- Free-tier AI enrichment: bookkeeping, queue, run log.
-- Read-only for the app; written only by the enrichment worker (service role).

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.job_enrichment (
  job_id          uuid        not null references public.jobs(id) on delete cascade,
  field_group     text        not null default 'job_core',
  body_hash       text        not null,              -- sha256 of the exact description text sent
  prompt_version  text        not null,              -- bump to re-run everything deliberately
  model           text        not null,
  status          text        not null default 'pending'
                  check (status in ('pending','ok','failed','parked','skipped')),
  attempts        smallint    not null default 0,
  last_error      text,
  output          jsonb,                             -- only values that passed the quote gate
  evidence        jsonb,                             -- verbatim quote per accepted field
  rejected        jsonb,                             -- values dropped by the gate, kept for audit
  tokens_in       integer     not null default 0,
  tokens_out      integer     not null default 0,
  cost_usd        numeric(12,6) not null default 0,
  run_id          text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (job_id, field_group)
);

create index if not exists job_enrichment_open_idx
  on public.job_enrichment (status, attempts) where status in ('pending','failed');
create index if not exists job_enrichment_updated_idx
  on public.job_enrichment (updated_at desc);

create table if not exists public.enrichment_runs (
  id           bigserial primary key,
  run_id       text        not null,
  started_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  finished_at  timestamptz,
  requests_used integer    not null default 0,       -- the number the daily cap is counted from
  rows_ok      integer     not null default 0,
  rows_failed  integer     not null default 0,
  tokens_in    bigint      not null default 0,
  tokens_out   bigint      not null default 0,
  cost_usd     numeric(12,6) not null default 0,
  stop_reason  text
);
create index if not exists enrichment_runs_day_idx on public.enrichment_runs (started_at desc);

-- Queue: every active job whose body is readable and whose fields are missing,
-- minus rows already done at the current body hash. Priority is computed here so
-- the worker only has to pick the top rows.
create or replace view public.job_enrichment_queue as
select b.job_id,
       b.body_text,
       b.missing_count,
       b.first_seen_at
from (
  select j.id as job_id,
         coalesce(nullif(btrim(d.description_text), ''), nullif(btrim(j.description), '')) as body_text,
         j.first_seen_at,
         ((j.salary_min is null)::int
          + ((j.experience_years_min is null and j.experience_years_max is null))::int
          + ((j.seniority_level is null or btrim(j.seniority_level) = ''))::int) as missing_count
  from public.jobs j
  left join public.job_descriptions d on d.job_id = j.id
  where j.is_active
) b
left join public.job_enrichment e
       on e.job_id = b.job_id and e.field_group = 'job_core'
where b.body_text is not null
  and length(b.body_text) >= 200
  and (
    e.job_id is null
    or (e.status in ('pending','failed') and e.attempts < 3)
    or (e.status = 'ok' and e.body_hash <> encode(extensions.digest(b.body_text, 'sha256'), 'hex'))
  );

-- Lock the new objects down: service role only.
alter table public.job_enrichment enable row level security;
alter table public.enrichment_runs enable row level security;
revoke all on public.job_enrichment   from anon, authenticated;
revoke all on public.enrichment_runs  from anon, authenticated;
revoke all on public.job_enrichment_queue from anon, authenticated;
revoke all on sequence public.enrichment_runs_id_seq from anon, authenticated;

-- The worker talks through PostgREST with the service role key (no new secret).
grant select, insert, update on public.job_enrichment  to service_role;
grant select, insert, update on public.enrichment_runs to service_role;
grant select on public.job_enrichment_queue            to service_role;
grant usage on sequence public.enrichment_runs_id_seq  to service_role;
