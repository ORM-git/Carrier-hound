-- ============================================================================
-- Job write change: one "seen" row per board, and bulk job updates.
-- CareerMonke / public schema. Drafted 22 Dec 2026 for the owner to run.
--
-- WHAT THIS FILE IS
--   Part 1  read-only checks and the two baseline numbers. Safe on its own.
--   Part 2  additive objects: one table, three functions, one trigger.
--   Part 3  a read-only list of what now exists.
--
-- HOW TO RUN IT
--   Paste the whole file once in the Supabase SQL editor. The editor sends the
--   script as one transaction, so if any statement fails the whole thing rolls
--   back and nothing is half-applied. Read Part 1's output first: it is printed
--   before Part 2 runs, but it does not stop Part 2. If a check comes back wrong,
--   stop after Part 1 and tell me; do not re-run Part 2.
--
-- WHAT IT TOUCHES
--   Adds a table, three functions and one trigger. It drops nothing, deletes no
--   row, rewrites no row, and changes no existing function. The one existing
--   thing it interacts with is the BEFORE UPDATE trigger jobs_touch_last_seen,
--   which is left exactly as it is (see the note above that trigger below).
--
-- WHAT IS INVENTED RATHER THAN READ FROM THE SPEC
--   The spec named the objects and what each must do; it did not give DDL. These
--   are my choices, and they are the parts to review:
--   1. job_board_seen has a fourth column, updated_at, and job_count defaults to 0.
--   2. record_job_boards_seen takes one jsonb array and returns the row count.
--   3. job_expiry_candidates takes its window as parameters (now, the unseen
--      cutoff, the posted cutoff, the usable floor, the skip flag, the row limit)
--      and returns the candidate rows. The spec named the function but not its
--      signature.
--      SUPERSEDED IN PRODUCTION (23 Dec 2026): the SQL lane split the backlog
--      count out of this function, because count(*) over () made one call do the
--      work of two. Production now has job_expiry_candidates without total_count
--      and a second function, job_expiry_candidate_count, with the same arguments
--      minus p_limit, returning bigint. This file carries that shape; scripts/
--      cleanup.ts calls both, and a dry run whose backlog number comes back
--      undefined is a failed stage, never a blank line.
--   4. jobs_apply_updates returns the ids it actually applied, so the ingest can
--      keep treating "not returned" as a lost race. It builds its SET list from
--      the keys each row carries, so it needs no hard-coded column list and
--      cannot drift from the table.
--   5. The trigger function is named stamp_job_last_seen_on_close and the trigger
--      is jobs_stamp_last_seen_on_close, AFTER UPDATE OF is_active.
--   6. The 7 days in job_expiry_candidates is the literal 7, not a setting: it is
--      cleanup.ts's unseenExpiryDays default, and the spec's board window is
--      deliberately the same number.
--
-- THREE FACTS THIS FILE ASSUMES ABOUT PRODUCTION
--   a. jobs.source_id is the full "provider:board" string the ingest builds with
--      buildSourceId(type, target), e.g. greenhouse:stripe. It is NOT the provider
--      alone. job_board_seen keys on exactly that string; a provider-only key
--      would match every board of that type at once, which is why Part 1 checks it.
--   b. jobs_touch_last_seen is a BEFORE UPDATE trigger that keeps OLD.last_seen_at
--      unless the caller passes a distinct value (repaired in
--      supabase/migrations/20261116d_repair_642_identity_and_similarity_safety.sql).
--      jobs_apply_updates relies on branch 1 of that function: it always sets
--      last_seen_at itself, so the trigger sees a distinct value and keeps it.
--      Neither new object fights that trigger, and it is not modified here.
--   c. Cleanup's two windows are cleanup.ts defaults: unseenExpiryDays = 7 and
--      permanentDeleteDays = 14. The expiry rule is last_seen_at < now() - 7 days;
--      the purge rule is last_seen_at < now() - 14 days.
-- ============================================================================


-- ============================================================================
-- PART 1 - READ-ONLY. Nothing below this line until Part 2 writes anything.
-- ============================================================================

-- P1-P8: one row per fact. `present` is what the file needs to be true.
select 'P1  jobs.source_id column' as check_name,
       exists (select 1 from information_schema.columns c
                where c.table_schema = 'public' and c.table_name = 'jobs'
                  and c.column_name = 'source_id') as present,
       coalesce((select c.data_type from information_schema.columns c
                  where c.table_schema = 'public' and c.table_name = 'jobs'
                    and c.column_name = 'source_id'), 'ABSENT') as detail
union all
select 'P2  jobs_touch_last_seen trigger',
       exists (select 1 from pg_trigger t
                where t.tgrelid = 'public.jobs'::regclass
                  and t.tgname = 'jobs_touch_last_seen' and not t.tgisinternal),
       coalesce((select pg_get_triggerdef(t.oid)
                   from pg_trigger t
                  where t.tgrelid = 'public.jobs'::regclass
                    and t.tgname = 'jobs_touch_last_seen' and not t.tgisinternal), 'ABSENT')
union all
select 'P3  job_board_seen table',
       to_regclass('public.job_board_seen') is not null,
       coalesce(to_regclass('public.job_board_seen')::text, 'ABSENT - this file creates it')
union all
select 'P4  jobs_apply_updates(jsonb) function',
       to_regprocedure('public.jobs_apply_updates(jsonb)') is not null,
       coalesce(to_regprocedure('public.jobs_apply_updates(jsonb)')::text,
                'ABSENT - this file creates it')
union all
select 'P5  record_job_boards_seen(jsonb) function',
       to_regprocedure('public.record_job_boards_seen(jsonb)') is not null,
       coalesce(to_regprocedure('public.record_job_boards_seen(jsonb)')::text, 'ABSENT - this file creates it')
union all
select 'P6  job_expiry_candidate_count(...) function',
       to_regprocedure('public.job_expiry_candidate_count(timestamptz,timestamptz,timestamptz,timestamptz,boolean)') is not null,
       coalesce(to_regprocedure('public.job_expiry_candidate_count(timestamptz,timestamptz,timestamptz,timestamptz,boolean)')::text,
                'ABSENT - this file creates it')
union all
select 'P6  job_expiry_candidates(...) function',
       to_regprocedure('public.job_expiry_candidates(timestamptz,timestamptz,timestamptz,timestamptz,boolean,integer)') is not null,
       coalesce(to_regprocedure('public.job_expiry_candidates(timestamptz,timestamptz,timestamptz,timestamptz,boolean,integer)')::text,
                'ABSENT - this file creates it')
union all
select 'P7  jobs_stamp_last_seen_on_close trigger',
       exists (select 1 from pg_trigger t
                where t.tgrelid = 'public.jobs'::regclass
                  and t.tgname = 'jobs_stamp_last_seen_on_close' and not t.tgisinternal),
       coalesce((select pg_get_triggerdef(t.oid)
                   from pg_trigger t
                  where t.tgrelid = 'public.jobs'::regclass
                    and t.tgname = 'jobs_stamp_last_seen_on_close' and not t.tgisinternal),
                'ABSENT - this file creates it')
union all
select 'P8  what cleanup.ts calls today for expiry candidates',
       true,
       'no function: a PostgREST select on public.jobs built by expiryCandidateQuery (scripts/cleanup.ts), '
       || 'is_active = true AND (expires_at < now OR last_seen_at < now-7d OR (posted_at < now-45d AND posted_at >= now-1825d)). '
       || 'countExpiryCandidates is the same predicate counted with head:true. After this file, cleanup can read '
       || 'job_expiry_candidates instead, which is the same predicate minus boards seen in the last 7 days.';

-- P9: the baseline. These two numbers are the comparison for every dry run after
-- this file is applied. Record them before you run Part 2, and again after.
--   candidates_now   = what countExpiryCandidates answers today (the dry run's
--                      backlogCandidates line)
--   purgeable_now    = inactive/expired rows past the 14-day purge cutoff (the dry
--                      run's purgeBacklogCandidates line)
select 'P9  baseline: expiry candidates (countExpiryCandidates)' as check_name,
       count(*)::bigint as value
  from public.jobs j
 where j.is_active = true
   and (j.expires_at < now()
        or j.last_seen_at < now() - interval '7 days'
        or (j.posted_at < now() - interval '45 days'
            and j.posted_at >= now() - interval '1825 days'));

select 'P9  baseline: purgeable (countPurgeCandidates)' as check_name,
       count(*)::bigint as value
  from public.jobs j
 where (j.is_active = false or j.status = 'expired')
   and j.last_seen_at < now() - interval '14 days';

-- P10: the columns the new objects read or write. Any row here with present = false
-- means this file must not be applied as it stands: tell me which one.
with needed(col) as (
  values ('id'), ('title'), ('company'), ('source'), ('source_id'), ('source_type'),
         ('last_seen_at'), ('posted_at'), ('expires_at'), ('is_active'), ('status')
)
select 'P10 columns the new objects need' as check_name,
       n.col as column_name,
       exists (select 1 from information_schema.columns c
                where c.table_schema = 'public' and c.table_name = 'jobs'
                  and c.column_name = n.col) as present
  from needed n
 order by n.col;

-- P11: how many boards the ingest would key on. Informational: it is the row count
-- job_board_seen will reach once board-seen is on, and it shows source_id is
-- per-board rather than per-provider.
select 'P11 distinct jobs.source_id values' as check_name,
       count(distinct j.source_id)::bigint as value,
       count(distinct split_part(j.source_id, ':', 1))::bigint as providers
  from public.jobs j
 where j.is_active = true and j.source_id is not null;


-- P12: THE GUARD. Part 1 prints; this block stops.
--
-- The transaction starts here, before the guard, on purpose. Everything from this
-- line to the final COMMIT is one unit: if the guard raises, every statement after
-- it fails inside an aborted transaction and nothing is committed, so a failed
-- preflight leaves no table, no function and no trigger behind - even in a client
-- that keeps going after an error instead of stopping at the first one.
begin;

-- P12: the guard itself. Part 1 prints; this block stops. Every prerequisite is checked
-- here again, from the same catalog queries, so a missing one cannot reach Part 2.
-- It raises with the check's name and the whole script rolls back, so a failed
-- preflight leaves nothing behind.
do $guard$
declare
  v_missing text;
begin
  if not exists (select 1 from information_schema.columns c
                  where c.table_schema = 'public' and c.table_name = 'jobs'
                    and c.column_name = 'source_id') then
    raise exception 'STOP at P1: public.jobs.source_id is absent. job_board_seen keys on it and the close trigger reads it. Nothing was created.';
  end if;

  if not exists (select 1 from pg_trigger t
                  where t.tgrelid = 'public.jobs'::regclass
                    and t.tgname = 'jobs_touch_last_seen' and not t.tgisinternal) then
    raise exception 'STOP at P2: the jobs_touch_last_seen trigger is absent. This file assumes the repaired liveness contract from 20261116d. Nothing was created.';
  end if;

  if to_regprocedure('public.jobs_apply_updates(jsonb)') is not null then
    raise exception 'STOP at P4: public.jobs_apply_updates(jsonb) already exists. That is the older NOT_APPLIED proposal, whose return type differs; the spec says do not apply both. Nothing was created.';
  end if;

  select string_agg(n.col, ', ' order by n.col) into v_missing
    from (values ('id'), ('title'), ('company'), ('source'), ('source_id'), ('source_type'),
                 ('last_seen_at'), ('posted_at'), ('expires_at'), ('is_active'), ('status')) as n(col)
   where not exists (select 1 from information_schema.columns c
                      where c.table_schema = 'public' and c.table_name = 'jobs'
                        and c.column_name = n.col);
  if v_missing is not null then
    raise exception 'STOP at P10: public.jobs is missing these columns: %. Nothing was created.', v_missing;
  end if;

  raise notice 'Preflight passed: source_id present, jobs_touch_last_seen present, no existing jobs_apply_updates, all 11 columns present. Creating the objects.';
end
$guard$;

-- ============================================================================
-- PART 2 - ADDITIVE OBJECTS. Creates or replaces; drops nothing.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 2.1 job_board_seen - one row per board per run, instead of one row per job.
-- ----------------------------------------------------------------------------
-- Why: stamping last_seen_at changes an indexed column, so every unchanged job
-- writes a new entry in every index on public.jobs even when the job did not
-- change. One row per board carries the same fact for the board.
--
-- source_id is the full "provider:board" string (see fact (a) at the top).
-- Service role only: no policy is created, so RLS admits no anon/authenticated
-- caller, and the grants are revoked from both.
create table if not exists public.job_board_seen (
  source_id  text        primary key,
  seen_at    timestamptz not null,
  job_count  integer     not null default 0,
  updated_at timestamptz not null default now()
);

-- PUBLIC, not just anon and authenticated: a new function is granted EXECUTE to PUBLIC implicitly, and a new table
-- carries no privilege for PUBLIC but a future default-privilege change can add one. Revoking from PUBLIC explicitly
-- is what makes "service role only" true rather than true-by-default-until-someone-changes-a-default.
alter table public.job_board_seen enable row level security;
revoke all on public.job_board_seen from public, anon, authenticated;
grant all on public.job_board_seen to service_role;

comment on table public.job_board_seen is
  'One row per ATS board: when the ingest last read the whole board. Written by record_job_boards_seen.';
comment on column public.job_board_seen.seen_at is
  'The fetch instant of the last complete read of this board. Never moves backward.';
comment on column public.job_board_seen.job_count is
  'How many rows that read returned. Kept for the run report, not read by cleanup.';

-- ----------------------------------------------------------------------------
-- 2.2 record_job_boards_seen - save a run's board rows in one call.
-- ----------------------------------------------------------------------------
-- Input: a jsonb array of {source_id, seen_at, job_count}. Never moves seen_at
-- backward: two overlapping runs can finish out of order, and the older read must
-- not make a board look stale. job_count follows the same rule, so it always
-- describes the read that set seen_at.
create or replace function public.record_job_boards_seen(p_boards jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  if p_boards is null or jsonb_typeof(p_boards) <> 'array' then
    raise exception 'record_job_boards_seen: p_boards must be a jsonb array';
  end if;

  insert into public.job_board_seen (source_id, seen_at, job_count)
  select b.source_id, b.seen_at, coalesce(b.job_count, 0)
    from jsonb_to_recordset(p_boards) as b(source_id text, seen_at timestamptz, job_count integer)
   where b.source_id is not null
     and b.seen_at is not null
  on conflict (source_id) do update
     set seen_at    = greatest(public.job_board_seen.seen_at, excluded.seen_at),
         job_count  = case when excluded.seen_at >= public.job_board_seen.seen_at
                           then excluded.job_count
                           else public.job_board_seen.job_count end,
         updated_at = now();

  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

revoke all on function public.record_job_boards_seen(jsonb) from public, anon, authenticated;
grant execute on function public.record_job_boards_seen(jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- 2.3 jobs_stamp_last_seen_on_close - a closing job inherits its board's time.
-- ----------------------------------------------------------------------------
-- Why this is needed at all: purge deletes closed jobs whose last_seen_at is more
-- than 14 days old. With board-seen on, a job that is still listed stops being
-- stamped, so its last_seen_at can be weeks old on the day it finally closes; the
-- next purge would delete it the same night instead of 14 days later. The trigger
-- gives it the board's time at the moment it closes, which starts its 14 days
-- from then.
--
-- It only ever moves last_seen_at forward, and only when the board has a row.
-- jobs_touch_last_seen (BEFORE UPDATE) keeps a caller-supplied last_seen_at, so it
-- leaves this value alone; see fact (b) at the top. The inner UPDATE does not touch
-- is_active, so it cannot re-fire this trigger.
create or replace function public.stamp_job_last_seen_on_close()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_seen timestamptz;
begin
  if new.source_id is null then
    return null;
  end if;

  select b.seen_at into v_seen
    from public.job_board_seen b
   where b.source_id = new.source_id;

  if v_seen is not null and (new.last_seen_at is null or new.last_seen_at < v_seen) then
    update public.jobs j
       set last_seen_at = v_seen
     where j.id = new.id
       and (j.last_seen_at is null or j.last_seen_at < v_seen);
  end if;

  return null;
end;
$$;

revoke all on function public.stamp_job_last_seen_on_close() from public, anon, authenticated;

create or replace trigger jobs_stamp_last_seen_on_close
  after update of is_active on public.jobs
  for each row
  when (old.is_active is true and new.is_active is false)
  execute function public.stamp_job_last_seen_on_close();

-- ----------------------------------------------------------------------------
-- 2.4 job_expiry_candidates - cleanup's candidate rows, in one call.
-- ----------------------------------------------------------------------------
-- The predicate is cleanup.ts's, unchanged, minus one exclusion: a row whose board
-- was read inside the last 7 days is not a candidate at all.
--
-- Why the exclusion covers all three rules and not only the unseen one: with
-- board-seen on, an unchanged row's last_seen_at and expires_at both stop moving
-- while its board is read every day. Judging that row on either date would expire
-- a live posting within days. A board read inside the 7-day window is the evidence
-- that its jobs are live, so it is the whole predicate that is skipped.
--
-- 7 is literal on purpose: it is cleanup.ts's unseenExpiryDays default, and the
-- spec's board window is deliberately that same number.
--
-- The parameters are the window cleanup already computes, so the function and the
-- caller cannot disagree about what "7 days" means. p_limit bounds the read exactly
-- as MAX_EXPIRY_ROWS_PER_RUN does today.
--
-- The backlog number is NOT in this result. It was, as count(*) over (), and the SQL
-- lane split it out on 23 Dec: the window function made every page pay for a count
-- over the whole set, and the count alone is now 322 ms through the function and
-- 436 ms through the index, against 12,182 ms before it. job_expiry_candidate_count
-- below is the same predicate without the rows.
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
as $$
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
$$;

revoke all on function public.job_expiry_candidates(timestamptz,timestamptz,timestamptz,timestamptz,boolean,integer) from public, anon, authenticated;
grant execute on function public.job_expiry_candidates(timestamptz,timestamptz,timestamptz,timestamptz,boolean,integer) to service_role;

-- ----------------------------------------------------------------------------
-- 2.4b job_expiry_candidate_count - the backlog number, without the rows.
-- ----------------------------------------------------------------------------
-- Same predicate and same window as the function above, minus the row limit: the
-- dry run's backlog is the whole filtered set, and the live run's read is one run's
-- worth of it. Two functions rather than one with a flag, because the count was the
-- expensive half of the combined call (23 Dec: 322 ms against 12,182 ms before the
-- index landed) and a caller that wants rows should not pay for it.
create or replace function public.job_expiry_candidate_count(
  p_now            timestamptz,
  p_unseen_cutoff  timestamptz,
  p_posted_cutoff  timestamptz,
  p_usable_floor   timestamptz,
  p_skip_unseen    boolean
)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::bigint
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
         );
$$;

revoke all on function public.job_expiry_candidate_count(timestamptz,timestamptz,timestamptz,timestamptz,boolean) from public, anon, authenticated;
grant execute on function public.job_expiry_candidate_count(timestamptz,timestamptz,timestamptz,timestamptz,boolean) to service_role;

-- ----------------------------------------------------------------------------
-- 2.5 jobs_apply_updates - one call for a batch of changed jobs.
-- ----------------------------------------------------------------------------
-- Same work as updateExistingJobs' per-row update, 25 rows per call:
--   * the race guard is the same: j.last_seen_at < the row's last_seen_at;
--   * an id that is not returned lost the race and is counted as such;
--   * a key that is missing keeps the stored value, and a key present with null
--     writes null, which is what a PostgREST PATCH does and what the older
--     docs/proposed/20261215_...NOT_APPLIED.sql function could not do.
--
-- The SET list is built per row from the keys that row carries, so this function
-- needs no hard-coded column list and cannot drift from the table. A key that is
-- not a writable column of public.jobs raises, so a caller bug is loud instead of
-- silently dropping a column. Nothing in the repo calls the older function of the
-- same name; if one exists, CREATE OR REPLACE fails on the return type, the whole
-- script rolls back, and nothing is half-applied.
create or replace function public.jobs_apply_updates(p_updates jsonb)
returns table (job_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row       jsonb;
  v_id        uuid;
  v_seen      timestamptz;
  v_keys      text[];
  v_writable  text[];
  v_unknown   text[];
  v_set       text;
  v_applied   uuid;
begin
  if p_updates is null or jsonb_typeof(p_updates) <> 'array' then
    raise exception 'jobs_apply_updates: p_updates must be a jsonb array';
  end if;

  for v_row in select value from jsonb_array_elements(p_updates)
  loop
    v_id := (v_row->>'id')::uuid;
    if v_id is null then
      raise exception 'jobs_apply_updates: a row carries no id';
    end if;
    v_seen := (v_row->>'last_seen_at')::timestamptz;
    if v_seen is null then
      raise exception 'jobs_apply_updates: row % carries no last_seen_at, which the race guard needs', v_id;
    end if;

    select array_agg(k order by k) into v_keys
      from jsonb_object_keys(v_row) as k
     where k <> 'id';

    select array_agg(k order by k) into v_writable
      from unnest(coalesce(v_keys, '{}'::text[])) as k
     where exists (
             select 1 from information_schema.columns c
              where c.table_schema = 'public'
                and c.table_name = 'jobs'
                and c.column_name = k
                and c.is_generated = 'NEVER'
           );

    select array_agg(k order by k) into v_unknown
      from unnest(coalesce(v_keys, '{}'::text[])) as k
     where not (k = any (coalesce(v_writable, '{}'::text[])));

    if v_unknown is not null then
      raise exception 'jobs_apply_updates: row % names column(s) that are not writable on public.jobs: %',
        v_id, array_to_string(v_unknown, ', ');
    end if;

    if v_writable is null or array_length(v_writable, 1) is null then
      continue;  -- nothing but the id: no statement to run
    end if;

    select string_agg(format('%I = r.%I', k, k), ', ' order by k) into v_set
      from unnest(v_writable) as k;

    execute format(
      'update public.jobs j set %s '
      'from jsonb_populate_record(null::public.jobs, $1::jsonb) r '
      'where j.id = $2 and j.last_seen_at < $3 '
      'returning j.id',
      v_set
    ) into v_applied using v_row, v_id, v_seen;

    if v_applied is not null then
      job_id := v_applied;
      return next;
    end if;
  end loop;
end;
$$;

revoke all on function public.jobs_apply_updates(jsonb) from public, anon, authenticated;
grant execute on function public.jobs_apply_updates(jsonb) to service_role;


-- ============================================================================
-- PART 3 - READ-ONLY. What now exists.
-- ============================================================================
select 'V1 job_board_seen' as object, to_regclass('public.job_board_seen')::text as definition
union all
select 'V2 record_job_boards_seen', to_regprocedure('public.record_job_boards_seen(jsonb)')::text
union all
select 'V3 job_expiry_candidates',
       to_regprocedure('public.job_expiry_candidates(timestamptz,timestamptz,timestamptz,timestamptz,boolean,integer)')::text
union all
select 'V4 jobs_apply_updates', to_regprocedure('public.jobs_apply_updates(jsonb)')::text
union all
select 'V3b job_expiry_candidate_count',
       to_regprocedure('public.job_expiry_candidate_count(timestamptz,timestamptz,timestamptz,timestamptz,boolean)')::text
union all
select 'V5 jobs_stamp_last_seen_on_close', (select pg_get_triggerdef(t.oid)
                                              from pg_trigger t
                                             where t.tgrelid = 'public.jobs'::regclass
                                               and t.tgname = 'jobs_stamp_last_seen_on_close'
                                               and not t.tgisinternal);

-- V6: the same predicate, now through the function. On an empty job_board_seen this
-- must equal P9's first number exactly; that is the check that the function is the
-- old predicate plus the board exclusion and nothing else.
select 'V6 expiry candidates through the function' as check_name,
       count(*)::bigint as rows_returned,
       (select public.job_expiry_candidate_count(
          now(), now() - interval '7 days', now() - interval '45 days', now() - interval '1825 days', false
        )) as backlog_total
  from public.job_expiry_candidates(
         now(),
         now() - interval '7 days',
         now() - interval '45 days',
         now() - interval '1825 days',
         false,
         10000
       );

-- V7: the purge baseline again, unchanged by this file. It must equal P9's second
-- number.
select 'V7 purgeable after apply' as check_name,
       count(*)::bigint as value
  from public.jobs j
 where (j.is_active = false or j.status = 'expired')
   and j.last_seen_at < now() - interval '14 days';

-- Everything above commits here, as one unit.
commit;


-- ============================================================================
-- ROLLBACK (do not run unless asked)
-- Turning the two ingest flags off is safe at any time while this file's objects
-- stay in place. Before dropping job_board_seen, copy the board times back to the
-- jobs, or a board's jobs lose their liveness and the next purge can delete them:
--
--   update public.jobs j
--      set last_seen_at = b.seen_at
--     from public.job_board_seen b
--    where j.source_id = b.source_id
--      and j.is_active
--      and (j.last_seen_at is null or j.last_seen_at < b.seen_at);
--
-- Then, and only then:
--   drop trigger if exists jobs_stamp_last_seen_on_close on public.jobs;
--   drop function if exists public.stamp_job_last_seen_on_close();
--   drop function if exists public.record_job_boards_seen(jsonb);
--   drop function if exists public.job_expiry_candidates(timestamptz,timestamptz,timestamptz,timestamptz,boolean,integer);
--   drop function if exists public.job_expiry_candidate_count(timestamptz,timestamptz,timestamptz,timestamptz,boolean);
--   drop function if exists public.jobs_apply_updates(jsonb);
--   drop table if exists public.job_board_seen;
-- ============================================================================
