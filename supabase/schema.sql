-- ============================================================
-- Career Hound — Supabase Schema
-- Run this in: Supabase Dashboard → SQL Editor → New query
-- ============================================================

-- ── COMPANIES TABLE ──────────────────────────────────────────────────────────
create table if not exists public.companies (
  id               uuid        primary key default gen_random_uuid(),
  name             text        not null,
  slug             text        unique not null,
  canonical_domain text,
  category         text        check (category is null or category in ('MNC_BIGTECH', 'HIGH_PRODUCT_YC', 'OTHER_STARTUPS', 'INDIAN_IT_AND_OTHER')),
  logo_url         text,
  ats_type         text,
  careers_url      text,
  domain           text,
  country          text,
  country_code     text,
  enabled          boolean     default true,
  failure_count    integer     default 0,
  last_success_at  timestamptz,
  last_failure_at  timestamptz,
  last_job_count   integer     default 0,
  created_at       timestamptz default now()
);

-- ── JOBS TABLE ───────────────────────────────────────────────────────────────
create table if not exists public.jobs (
  id              uuid        primary key default gen_random_uuid(),
  company         text        not null,
  company_id      uuid        references public.companies(id) on delete set null,
  title           text        not null,
  location        text        not null,
  country         text,
  country_code    text,
  remote          boolean     default false,
  is_remote       boolean     default false,
  remote_scope    text        check (remote_scope in ('remote', 'hybrid', 'onsite', 'any')),
  remote_eligibility text,
  job_type        text        check (job_type in ('job', 'internship', 'full-time', 'part-time', 'contract', 'other')),
  category        text,
  role_category   text        check (role_category is null or role_category in ('SDE', 'AI_ML', 'CLOUD', 'DATA', 'OTHER')),
  top_keywords    text[]      default '{}'::text[],
  salary_text     text,                          -- e.g. "$120k–$160k" or null = "Not listed"
  salary_min      numeric,
  salary_max      numeric,
  salary_period   text,
  currency        text        default 'USD',
  description     text,                          -- Auth-gated — never returned to guests
  skills          text[],                        -- Auth-gated — never returned to guests
  apply_url       text,                          -- Auth-gated — direct ATS link
  logo_url        text,
  source          text,                          -- e.g. 'greenhouse', 'lever', 'ashby', 'remotive'
  source_type     text,                          -- e.g. 'ats', 'api', 'feed', 'direct'
  source_job_id   text,                          -- ID from source system
  source_url      text,                          -- The careers page this job was scraped from
  source_priority smallint    default 2 check (source_priority is null or source_priority in (1, 2)),
  dedupe_hash     text,                          -- SHA-256 of normalized company + normalized title + country + city
  verified        boolean     default false,
  posted_at       timestamptz default now(),
  discovered_at   timestamptz default now(),
  expires_at      timestamptz,
  first_seen_at   timestamptz default now(),
  last_seen_at    timestamptz default now(),
  is_active       boolean     default true,
  status          text        default 'active' check (status in ('active', 'expired')),
  created_at      timestamptz default now()
);

-- ── PROFILES TABLE ───────────────────────────────────────────────────────────
create table if not exists public.profiles (
  user_id      uuid        primary key references auth.users on delete cascade,
  full_name    text,
  target_roles text[],
  created_at   timestamptz default now()
);

-- ── ROW LEVEL SECURITY ───────────────────────────────────────────────────────
alter table public.jobs     enable row level security;
alter table public.profiles enable row level security;

-- Jobs: any authenticated or anonymous user can SELECT active jobs.
-- Full vs teaser field split is enforced in the API route, not RLS.
-- This keeps RLS simple and correct; the API is the enforcement point.
drop policy if exists "jobs_public_read" on public.jobs;
create policy "jobs_public_read"
  on public.jobs
  for select
  using (is_active = true or status = 'active');

-- Profiles: owner can read their own profile
drop policy if exists "profiles_owner_select" on public.profiles;
create policy "profiles_owner_select"
  on public.profiles
  for select
  using (auth.uid() = user_id);

-- Profiles: owner can insert their own profile
drop policy if exists "profiles_owner_insert" on public.profiles;
create policy "profiles_owner_insert"
  on public.profiles
  for insert
  with check (auth.uid() = user_id);

-- Profiles: owner can update their own profile
drop policy if exists "profiles_owner_update" on public.profiles;
create policy "profiles_owner_update"
  on public.profiles
  for update
  using (auth.uid() = user_id);

-- ── INDEXES ──────────────────────────────────────────────────────────────────
create index if not exists jobs_status_idx
  on public.jobs (status);

create index if not exists jobs_is_active_idx
  on public.jobs (is_active);

create index if not exists jobs_first_seen_idx
  on public.jobs (first_seen_at desc);

create index if not exists jobs_posted_at_idx
  on public.jobs (posted_at desc);

create index if not exists jobs_last_seen_at_idx
  on public.jobs (last_seen_at desc);

create index if not exists jobs_company_idx
  on public.jobs (company);

-- Unique index on (source, source_job_id) for reliable deduplication & upserts
create unique index if not exists jobs_source_source_job_id_unique
  on public.jobs (source, source_job_id)
  where source is not null and source_job_id is not null;

-- Partial indexes on is_active = true for fast filtering by category, country, and posted_at DESC
create index if not exists idx_jobs_active_category
  on public.jobs (category)
  where is_active = true;

create index if not exists idx_jobs_active_role_category
  on public.jobs (role_category)
  where is_active = true;

create index if not exists idx_jobs_active_country
  on public.jobs (country, country_code)
  where is_active = true;

create index if not exists idx_jobs_active_posted_at_desc
  on public.jobs (posted_at desc)
  where is_active = true;

create index if not exists idx_jobs_active_category_country_posted_at
  on public.jobs (category, country, posted_at desc)
  where is_active = true;

-- Prevent duplicate jobs from the same ATS (same apply URL = same job)
create unique index if not exists jobs_apply_url_unique
  on public.jobs (apply_url)
  where apply_url is not null;

-- ── AUTO-UPDATE last_seen_at FUNCTION ────────────────────────────────────────
-- When the ingestion worker touches an existing job, update last_seen_at.
create or replace function public.touch_job_last_seen()
returns trigger language plpgsql as $$
begin
  new.last_seen_at := now();
  return new;
end;
$$;

drop trigger if exists jobs_touch_last_seen on public.jobs;
create trigger jobs_touch_last_seen
  before update on public.jobs
  for each row execute function public.touch_job_last_seen();


-- ── JOB FETCH EVIDENCE (applied from 20261222a_job_fetch_evidence.sql) ───────
-- One row per board fetch, written by both ingest pipelines. The table has been live since 1 Dec 2026; the
-- migration records its shape so a rebuilt database comes up with it.
create table if not exists public.job_fetch_evidence (
  id                     uuid primary key default gen_random_uuid(),
  version                text not null check (char_length(version) between 1 and 64),
  source                 text not null check (char_length(source) between 1 and 200),
  board                  text not null check (char_length(board) between 1 and 200),
  pipeline               text not null check (pipeline in ('ts', 'python')),
  schema_mapping_version text not null check (char_length(schema_mapping_version) between 1 and 64),
  started_at             timestamptz not null,
  finished_at            timestamptz not null,
  pages                  jsonb not null check (jsonb_typeof(pages) = 'array'),
  reported_total         integer check (reported_total is null or reported_total >= 0),
  mapped_jobs            integer not null check (mapped_jobs >= 0),
  complete               boolean not null,
  completeness_reason    text not null check (char_length(completeness_reason) between 1 and 100),
  created_at             timestamptz not null default now(),
  check (finished_at >= started_at)
);

create index if not exists job_fetch_evidence_board_recent_idx
  on public.job_fetch_evidence (source, board, finished_at desc);

alter table public.job_fetch_evidence enable row level security;
revoke all on public.job_fetch_evidence from public, anon, authenticated;
grant select on public.job_fetch_evidence to service_role;


-- ── JOB FUNCTION STAMP CONTROL (applied from 20261224a/20261224b) ───────────
-- Single-row switch for the BEFORE INSERT job-function stamp on public.jobs. The trigger does nothing unless
-- enabled is true, and it only stamps rows whose jobs.source is listed in source_types - source names such as
-- 'greenhouse', never jobs.source_type values such as 'ats'. Ships disabled; enabling one source at a time is the
-- deliberate rollout step.
create table if not exists public.job_function_stamp_control (
  id         boolean primary key default true,
  enabled    boolean not null default false,
  source_types text[] not null default array[]::text[],
  updated_at timestamptz not null default now(),
  constraint job_function_stamp_control_singleton check (id)
);

insert into public.job_function_stamp_control (id, enabled, source_types)
values (true, false, array[]::text[])
on conflict (id) do nothing;

alter table public.job_function_stamp_control enable row level security;
revoke all on public.job_function_stamp_control from public, anon, authenticated;
grant select on public.job_function_stamp_control to service_role;

-- ── JOB LOCATIONS + FIELD PROVENANCE (applied from 20261230c) ───────────────
-- job_locations is the city filter's read path and the ingest's write target (976,377 rows in production, 189 MB);
-- job_field_provenance records which enriched field was promoted, conflicted or refused. Both are migration-only in
-- origin and are carried here as the hand-run baseline so a fresh SQL-editor run creates them with the same shape.
create table if not exists public.job_locations (
  job_id        uuid          not null,
  location      text          not null,
  country_code  text          null,
  work_model    text          not null default 'unknown',
  is_primary    boolean       not null default false,
  source        text          null,
  first_seen_at timestamptz   not null default now(),
  last_seen_at  timestamptz   not null default now(),
  constraint job_locations_pkey primary key (job_id, location),
  constraint job_locations_job_id_fkey foreign key (job_id) references public.jobs(id) on delete cascade
);

create sequence if not exists public.job_field_provenance_id_seq;

create table if not exists public.job_field_provenance (
  id              bigint       not null default nextval('public.job_field_provenance_id_seq'),
  job_id          uuid         not null,
  column_name     text         not null,
  outcome         text         not null,
  reason          text         null,
  value_text      text         null,
  source_value    text         null,
  job_field_group text         null,
  model           text         null,
  prompt_version  text         null,
  body_hash       text         null,
  promoted_at     timestamptz  not null default now(),
  constraint job_field_provenance_pkey primary key (id),
  constraint job_field_provenance_job_id_fkey foreign key (job_id) references public.jobs(id) on delete cascade,
  constraint job_field_provenance_outcome_check check (outcome in ('promoted','conflict','refused'))
);

alter table public.job_locations enable row level security;
revoke all on table public.job_locations from public, anon, authenticated;
grant select, insert, update on table public.job_locations to service_role;

alter table public.job_field_provenance enable row level security;
revoke all on table public.job_field_provenance from public, anon, authenticated;
grant select, insert, update on table public.job_field_provenance to service_role;
