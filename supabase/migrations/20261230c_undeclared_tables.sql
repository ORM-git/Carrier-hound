-- 20261230c_undeclared_tables.sql
--
-- Three things that exist in production and cannot be built from this repository. One defect, one file:
--   1. public.job_locations        - 976,377 rows, 189 MB in production, and the ingest is writing to it right now
--                                    (18 rows moved between two reads a minute apart). The city filter reads it.
--   2. public.job_field_provenance - 12 columns, empty, no declaration anywhere in the tree.
--   3. public.job_enrichment       - the TABLE is declared in 20261227j_job_enrichment_capture.sql, whose header says
--                                    it left the indexes out because no view needed them. This file adds ONLY the two
--                                    indexes. It does not touch that table's columns: a second declaration of the same
--                                    table is how two files start disagreeing.
--
-- All definitions are production's own, supplied verbatim on 30 Dec 2026. Nothing is tidied or renamed.
--
-- WHY PLAIN CREATE INDEX AND NOT CONCURRENTLY
-- `job_locations` is populated in production but EMPTY in a fresh build, which is the only place this file has work to
-- do: against production every statement below is already satisfied (IF NOT EXISTS everywhere), and against a fresh
-- database the tables were created moments earlier by this same file. A plain build is therefore correct here and
-- CONCURRENTLY would be wrong: CONCURRENTLY cannot run inside a transaction, and it exists to avoid blocking writes to a
-- table that is already live. The repository's lock-safety guard
-- (scripts/test-migration-index-lock-safety.ts) scopes itself to public.jobs only, so these tables are outside it - and
-- nothing in this file creates an index on public.jobs.
--
-- Every statement is idempotent: IF NOT EXISTS on the tables, the sequence and the indexes, and an existence guard on
-- each ADD CONSTRAINT, because Postgres has no ADD CONSTRAINT IF NOT EXISTS.
--
-- NOT VALID IS LOAD-BEARING on the two job_locations CHECKs. As plain CHECKs, a build validates them against every row;
-- as NOT VALID they are added and enforced on new writes without a validation pass. Production has them NOT VALID and
-- this file reproduces that. Do not "fix" them to plain CHECKs.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. public.job_locations
-- ---------------------------------------------------------------------------------------------------------------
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

-- Postgres has no ADD CONSTRAINT IF NOT EXISTS, so each is guarded: against production the constraint already
-- exists and this is a no-op, and on a fresh build it is added NOT VALID. Without the guard this file would fail on
-- production with "constraint already exists" - the one thing a schema-sync migration must never do.
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'job_locations_country_code_shape'
                    and conrelid = 'public.job_locations'::regclass) then
    alter table public.job_locations
      add constraint job_locations_country_code_shape
      check (country_code is null or country_code ~ '^[A-Z]{2}$') not valid;
  end if;
end
$$;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'job_locations_work_model_allowed'
                    and conrelid = 'public.job_locations'::regclass) then
    alter table public.job_locations
      add constraint job_locations_work_model_allowed
      check (work_model in ('remote','onsite','hybrid','unknown')) not valid;
  end if;
end
$$;

-- RLS and grants, mirroring 20261227j_job_enrichment_capture.sql exactly for its own table (30 Dec 2026). Without
-- these three lines a fresh build lands the table with the default grants and no row-level security, which leaves it
-- readable and writable by anon and authenticated. That matters most here: this is the ingest's write target and the
-- city filter's read path, so an anon-writable copy is a table anyone can poison. The shape is the sibling's, not a
-- policy model invented for this file - RLS on, everything revoked from PUBLIC/anon/authenticated, service_role gets
-- what the sibling gives it and nothing more.
alter table public.job_locations enable row level security;
revoke all on table public.job_locations from public, anon, authenticated;
grant select, insert, update on table public.job_locations to service_role;

create index if not exists job_locations_country_code_idx
  on public.job_locations (country_code) where country_code is not null;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. public.job_field_provenance
-- ---------------------------------------------------------------------------------------------------------------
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

-- Same three lines as the sibling table, for the same reason (30 Dec 2026): a fresh build otherwise lands this with
-- default grants and no row-level security. It is written by the enrichment worker and read by nothing else, so
-- service_role gets the sibling's set and anon/authenticated get nothing.
alter table public.job_field_provenance enable row level security;
revoke all on table public.job_field_provenance from public, anon, authenticated;
grant select, insert, update on table public.job_field_provenance to service_role;

create index if not exists job_field_provenance_group_idx
  on public.job_field_provenance (job_id, job_field_group, outcome);

create index if not exists job_field_provenance_job_idx
  on public.job_field_provenance (job_id, column_name);

-- ---------------------------------------------------------------------------------------------------------------
-- 3. public.job_enrichment - indexes only. The table is declared in 20261227j_job_enrichment_capture.sql.
-- ---------------------------------------------------------------------------------------------------------------
create index if not exists job_enrichment_open_idx
  on public.job_enrichment (status, attempts) where status in ('pending','failed');

create index if not exists job_enrichment_updated_idx
  on public.job_enrichment (updated_at desc);

-- ===============================================================================================================
-- ROLLBACK. This file is additive, so the undo is dropping what it created - and the two tables are the ones that
-- matter, because a database built from history had neither:
--   drop table if exists public.job_locations;
--   drop table if exists public.job_field_provenance;
--   drop sequence if exists public.job_field_provenance_id_seq;
--   drop index if exists public.job_enrichment_open_idx;
--   drop index if exists public.job_enrichment_updated_idx;
-- READ THIS BEFORE RUNNING ANY OF IT. On production every statement above is already satisfied and this file should
-- never be applied there at all; `public.job_locations` holds 976,377 rows written by the ingest, so dropping it on
-- production is data loss, not a rollback. The undo above is for a build from history, which is the only database this
-- file has work to do in.
-- ===============================================================================================================
