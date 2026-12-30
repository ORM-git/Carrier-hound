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

-- ---------------------------------------------------------------------------------------------------------------
-- 4. public.jobs_feed_public - the view over jobs, moved here from 20261230b
--
-- ONE FILE, TWO VIEWS (30 Dec 2026, main's call). The view inventory says eight and each of the two trees alone built
-- seven, so the pair could not both be green read alone - stacking two cards that are each red alone only moves the
-- problem to whoever merges second. Both views now live in the file that creates what they read, and the ordering
-- guarantee holds for both: this one needs `public.jobs` (created long before), `job_promotion_gap` needs the two
-- tables above.
--
-- 16 columns in production's order, filters on is_active = true and nothing else, definition supplied verbatim.
-- NOTE: it does not select or filter `hidden`, so anything reading the view alone cannot exclude a moderation-hidden
-- row without joining back to jobs. That is a property of the production definition, reproduced exactly rather than
-- fixed in a schema-sync migration: adding `hidden` here would be a behaviour change wearing a sync's clothes.
-- ---------------------------------------------------------------------------------------------------------------
create or replace view public.jobs_feed_public as
 SELECT id,
    title,
    location,
    category,
    remote,
    remote_scope,
    remote_eligibility,
    country_code,
    job_type,
    verified,
    posted_at,
    created_at,
    first_seen_at,
    status,
    is_active,
    source_type
   FROM public.jobs
  WHERE is_active = true;

-- Same treatment as the other view: anon and authenticated get nothing, service_role gets SELECT.
revoke all on table public.jobs_feed_public from public, anon, authenticated;
grant select on table public.jobs_feed_public to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. public.job_promotion_gap - the view that reads the two tables above
--
-- MOVED HERE FROM 20261230b (30 Dec 2026), and the ordering is the whole reason. Files sort by name, so 20261230b runs
-- BEFORE this file: a view in that file that reads `job_enrichment` and `job_field_provenance` would find neither, take
-- its "dependencies absent" branch on every fresh build, and leave the build with the view silently missing and nothing
-- red. At the end of this file both tables exist by construction.
--
-- The to_regclass check STAYS even though the ordering now guarantees it. It costs one catalogue read and it is the
-- difference between "this file's own ordering is right" and "this file assumes its own ordering", and the second one is
-- what just bit us.
--
-- Definition is production's own pg_get_viewdef, supplied verbatim: 5 columns, updated_at aliased to enriched_at, the
-- NOT EXISTS over job_field_provenance with outcome = 'promoted'.
-- ---------------------------------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.job_enrichment') is not null
     and to_regclass('public.job_field_provenance') is not null then
    execute $view$
      create or replace view public.job_promotion_gap as
       SELECT job_id,
          field_group,
          model,
          prompt_version,
          updated_at AS enriched_at
         FROM public.job_enrichment e
        WHERE status = 'ok'::text AND NOT (EXISTS ( SELECT 1
                 FROM public.job_field_provenance p
                WHERE p.job_id = e.job_id AND p.job_field_group = e.field_group AND p.outcome = 'promoted'::text))
    $view$;
    -- The view reads two tables that anon and authenticated cannot read; leaving the view itself readable would hand
    -- back exactly what the table grants above take away. Same shape as 20261227j_job_enrichment_capture.sql's view.
    revoke all on table public.job_promotion_gap from public, anon, authenticated;
    grant select on table public.job_promotion_gap to service_role;
  else
    raise notice 'job_promotion_gap not created: job_enrichment and/or job_field_provenance are absent from this database';
  end if;
end
$$;

-- ===============================================================================================================
-- ROLLBACK. This file is additive, so the undo is dropping what it created - and the two tables are the ones that
-- matter, because a database built from history had neither:
--   drop view if exists public.jobs_feed_public;
--   drop view if exists public.job_promotion_gap;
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
