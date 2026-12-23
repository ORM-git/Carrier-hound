-- job_board_seen + job_expiry_candidates: the two objects production already runs (23 Dec 2026)
--
-- Why this file exists: both objects are live in the production database and no migration in this repository
-- creates either one. They were applied from docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql
-- during the board-seen rollout, and that file was never promoted.
--
-- What the gap costs: supabase/schema.generated.sql is generated from the migration files
-- (scripts/generate-schema-dump.ts), so neither object appears in the dump and no test can see them. A fresh
-- environment gets no table and no function, and scripts/cleanup.ts falls back to the PostgREST predicate - the
-- exact read the function exists to replace - without saying so loudly, because a missing relation is a supported
-- state there (isFunctionMissingError treats 42P01 as "not applied here").
--
-- Written against what production actually has, read on 23 Dec 2026:
--   * job_board_seen: source_id text primary key, seen_at timestamptz not null, job_count integer not null default 0,
--     updated_at timestamptz not null default now(); RLS enabled with no policies; no grant to anon or authenticated,
--     all privileges to service_role.
--   * job_expiry_candidates: NINE columns, no total_count; STABLE, SECURITY DEFINER, search_path pinned to public;
--     EXECUTE revoked from PUBLIC/anon/authenticated and granted to service_role only.
-- Its deployed plan, measured the same day: Limit -> Incremental Sort (presorted on posted_at) -> Nested Loop Anti
-- Join -> Index Scan Backward using idx_jobs_active_posted_at_desc, 10,000 rows in 65 ms.
--
-- A count(*) over () in this function was measured separately at ~19.6 s per call, because a window count forces
-- the whole candidate set (534,505 rows) to be materialised and sorted before LIMIT can apply. The deployed body
-- does not carry one and must not gain one: the ordered index scan is what makes the read cheap.
--
-- Applying this to production, where both objects exist, is a no-op: `create table if not exists` and a
-- `create or replace function` with the same signature and the same nine columns change nothing, and the privilege
-- statements restate what is already granted. On a fresh database it creates them.
--
-- Why the function is created inside a guard: a SQL function body is validated when it is created, and this body
-- reads jobs.source_id. Every database this migration is applied to in production has that column, but the #642
-- rehearsal (scripts/test-16a-repair-aware.ts) replays the whole chain onto a reconstructed pre-#642 schema that adds
-- jobs.source_id afterwards, and there an unguarded create fails the migration outright. So the create runs only
-- where its columns exist, and says so when they do not. Nothing is skipped on a database that can hold the
-- function: the guard tests for the column, not for a test environment.
--
-- =============================================================================
-- ROLLBACK (commented, never executed):
--   drop function if exists public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer);
--   drop table if exists public.job_board_seen;
-- =============================================================================

create table if not exists public.job_board_seen (
  source_id  text        not null primary key,
  seen_at    timestamptz not null,
  job_count  integer     not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.job_board_seen enable row level security;

revoke all on table public.job_board_seen from public;
revoke all on table public.job_board_seen from anon, authenticated;
grant all on table public.job_board_seen to service_role;

do $guard$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'jobs'
       and column_name = 'source_id'
  ) then
    raise notice 'job_expiry_candidates not created: public.jobs has no source_id in this database';
    return;
  end if;

  execute $ddl$
    create or replace function public.job_expiry_candidates(
      p_now            timestamptz,
      p_unseen_cutoff  timestamptz,
      p_posted_cutoff  timestamptz,
      p_usable_floor   timestamptz,
      p_skip_unseen    boolean,
      p_limit          integer
    )
    returns table (
      id           uuid,
      title        text,
      company      text,
      source       text,
      source_id    text,
      source_type  text,
      last_seen_at timestamptz,
      posted_at    timestamptz,
      expires_at   timestamptz
    )
    language sql
    stable
    security definer
    set search_path = public
    as $body$
      select j.id, j.title, j.company, j.source, j.source_id, j.source_type,
             j.last_seen_at, j.posted_at, j.expires_at
        from public.jobs j
       where j.is_active = true
         and (
               j.expires_at < p_now
            or (not coalesce(p_skip_unseen, false) and j.last_seen_at < p_unseen_cutoff)
            or (j.posted_at < p_posted_cutoff and j.posted_at >= p_usable_floor)
             )
         and not exists (
               select 1
                 from public.job_board_seen b
                where b.source_id = j.source_id
                  and b.seen_at >= p_now - interval '7 days'
             )
       order by j.posted_at asc nulls last, j.id asc
       limit greatest(coalesce(p_limit, 10000), 0);
    $body$;
  $ddl$;

  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from public';
  execute 'revoke execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) from anon, authenticated';
  execute 'grant execute on function public.job_expiry_candidates(timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) to service_role';
end
$guard$;
