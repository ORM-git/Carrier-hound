-- ============================================================================
-- Migration: 20261228d_jobs_search_vector_location.sql
-- Purpose:   Put location into the search vector as its own lexemes, so the multi-word Pro predicate can stop carrying
--            a legacy arm that matches place words by ILIKE.
--
-- What this card is FOR, in one sentence: the backfill is not a fix in itself. It is what makes it safe to delete the
-- legacy AND-of-ORs arm from the multi-word Pro search predicate, and that arm is where the 8.8 seconds actually
-- lives. Read alone this file looks like a search improvement; what it buys is permission for the predicate change
-- that follows it (the search lane's card), and that card cannot land until
-- public.jobs_search_vector_location_gaps() reports zero missing location lexemes in production.
--
-- Why the vector needs location at all: search_vector carries title at A, company at B and description at C, and no
-- location. The legacy arm in the predicate ORs a full-text match with an AND-of-ORs over title, company and
-- location, which adds zero rows and 8.8 seconds of heap recheck - it is the only thing that matches a place word.
-- A predicate cannot be simplified until a place word is a lexeme.
--
-- Shape, decided 28 Dec 2026:
--   * Raw location, weight D. Raw restores exactly what the legacy arm matched. City would need the alias map applied
--     on the query side before a reader typing Gurgaon could ever match gurugram.
--   * Title A, company B, description C are unchanged. This file appends one arm and touches nothing else in the
--     expression: CREATE OR REPLACE rewrites the whole body, so any difference in coalesce order, config name or
--     concatenation order would rewrite 888,422 vectors with something that is not what is there now plus one arm.
--   * The trigger is RE-ISSUED, not only the function body. It is declared BEFORE INSERT OR UPDATE OF title, company,
--     description, so location has to join that column list or a row whose location alone changes never recomputes and
--     the backfill drifts from the day after it runs. This is the part that would otherwise be missed.
--   * The GIN index is not dropped and the trigger is not disabled during the backfill: once the function is replaced
--     new writes are already correct, so the backfill only has to fix what came before.
--
-- Two observations recorded rather than fixed, deliberately:
--   * The function is not SECURITY DEFINER and has no pinned search_path, so it resolves the 'english' config through
--     the caller's search_path. Pinning it here would change behaviour for every writer at the same moment as a vector
--     change, and two changes at once make a rollback guesswork. Separate card.
--   * The presence check in the verification function can pass without the D weight when the same words also appear in
--     the description. It verifies presence, which is what "the legacy arm can be deleted" needs; it is not a weight
--     assertion.
--
-- Status:    APPLIED in production on 2026-12-28 at 09:40:31Z. The ledger row exists and its sha is
--            866150a3600cbcce72c96123e564148b7f2857a806f86094430ad240410ec199. The catalog shows
--            trg_jobs_search_vector_update as BEFORE INSERT OR UPDATE OF title, company, description, location on
--            public.jobs, i.e. the column list this file sets, not the three-column one it replaced.
--
--            Do not apply it again. The guard below refuses a body that already carries a D arm, so a second run fails
--            loudly rather than double-applying; that refusal is what a re-run looks like, not a broken migration.
--
--            An earlier revision of this header said NOT APPLIED, because the file was written before the SQL lane
--            applied it. That was true when written and false within the hour, which is why the status line carries the
--            timestamp and the ledger sha rather than a word.
--
-- THE ROLLBACK'S INPUT, and where it comes from now that this is applied: the definition this file replaced is
--   select pg_get_functiondef('public.jobs_search_vector_update'::regproc);
-- as it stood BEFORE 09:40:31Z on 28 Dec 2026 - from the apply record or a backup taken before the apply, not from a
-- query now, which returns this file's body. The management API returns no notices, so the guard's raise notice below
-- never reached the operator; a comment in an earlier draft claimed it was enough. It is not.
--
-- Measured in the 28 Dec 2026 production rehearsal: jobs_search_vector_location_gaps() reports 849,630 of 888,422 rows
-- (95.6%) missing their location lexemes, with empty_vector at 3 and unchanged. So the backfill's work set is about 425
-- batches of 2,000, not the whole table. That function is a full scan costing about 22 seconds per call, which is why
-- it is not a progress meter: the backfill reports the rows it fixed, and the verification runs at the start and at the
-- end only.
--
-- ROLLBACK (in order):
--   1. Re-execute the captured pg_get_functiondef text for public.jobs_search_vector_update. On a database where the
--      function did not exist before this file (a chain replay), there is nothing to restore: skip this step and drop
--      the function in step 3 with `drop function if exists public.jobs_search_vector_update();`.
--   2. drop trigger if exists trg_jobs_search_vector_update on public.jobs;
--      create trigger trg_jobs_search_vector_update
--        before insert or update of title, company, description on public.jobs
--        for each row execute function public.jobs_search_vector_update();
--   3. drop function if exists public.jobs_backfill_search_vector_location(integer, integer, integer);
--      drop function if exists public.jobs_search_vector_location_gaps();
--   4. The vectors themselves: rows the backfill touched now carry the D arm. Re-running the old function on every row
--      is a maintenance window, and it is not required for correctness - a vector with an extra lexeme still matches
--      everything it matched before, and the D weight is the lowest. Leave them, and say so in the rollback note.
-- ============================================================================

-- ============================================================================
-- 1. The guard, before anything is replaced
-- ============================================================================
-- It fails the migration rather than replacing a body it does not recognise. Three setweight arms and no 'D' weight is
-- the shape production has today; anything else means the body has changed under this file and a blind replace would
-- silently drop whatever was added. When the function is ABSENT it does not fail: it says so and lets the
-- create-or-replace below create it, because a database built from migrations alone has never had it and refusing there
-- would break every chain-replay suite rather than protect anything. The notice it raises is for a client that displays notices; the Supabase management
-- API does not, so the header's SELECT is the record and this is only a second pair of eyes.
do $guard$
declare
  v_def text;
  v_arms integer;
begin
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'jobs_search_vector_update'
  ) then
    -- Absent is not an error. The function lives in production and no migration creates it, so a database built from
    -- migrations alone has never had it - which is what the chain-replay suites do on every run
    -- (test-16a-repair-aware, test-resumes-direct-write-block, test-ingest-pglite-integration). The create-or-replace
    -- below creates it there: there is no body to protect and nothing to replace, so the guard has nothing to say.
    raise notice 'jobs_search_vector_update is absent: creating it (a database built from migrations alone has never had it)';
    return;
  end if;

  v_def := pg_get_functiondef('public.jobs_search_vector_update'::regproc);
  v_arms := (length(v_def) - length(replace(v_def, 'setweight', ''))) / length('setweight');

  raise notice 'jobs_search_vector_update, the body this migration replaces:%', E'\n' || v_def;

  if v_arms <> 3 then
    raise exception 'expected 3 setweight arms in jobs_search_vector_update, found %: the body has changed and this file will not guess at it', v_arms;
  end if;
  if v_def like '%''D''%' then
    raise exception 'jobs_search_vector_update already carries a D arm: this migration has been applied, or the body changed';
  end if;
end
$guard$;

-- ============================================================================
-- 2. The function: the same expression plus one arm
-- ============================================================================
-- Attributes are stated exactly as production has them: plpgsql, returns trigger, NOT security definer, and no
-- search_path pin. Adding either here would change behaviour for every writer, which is not this card.
create or replace function public.jobs_search_vector_update()
returns trigger
language plpgsql
as $function$
begin
  new.search_vector :=
       setweight(to_tsvector('english', coalesce(new.title, '')), 'A')
    || setweight(to_tsvector('english', coalesce(new.company, '')), 'B')
    || setweight(to_tsvector('english', coalesce(new.description, '')), 'C')
    || setweight(to_tsvector('english', coalesce(new.location, '')), 'D');
  return new;
end;
$function$;

-- This expression is built TWICE in this file: here with NEW, and again in the backfill below with j. They are
-- byte-identical today and share nothing. An edit to one has to be made to the other, or the trigger and the backfill
-- drift apart silently - a backfill writing a different vector than the trigger would leave rows that look fixed and
-- are not. There is no single definition because the trigger reads NEW and the backfill reads a row it is updating, and
-- a helper function would add a call per row on the hottest write path in the table.

-- A trigger function is never called directly - EXECUTE is checked when the trigger is created, not when it fires - so
-- these two statements change no behaviour. They are here because the repo's grant policy requires every function this
-- repo creates to carry its own revoke, and a function left executable by anon is the kind of thing that outlives the
-- reason it was allowed.
revoke all on function public.jobs_search_vector_update() from public, anon, authenticated;
grant  execute on function public.jobs_search_vector_update() to service_role;

-- ============================================================================
-- 3. The trigger, re-issued with location in its column list
-- ============================================================================
-- DROP + CREATE is the only way to change an UPDATE OF list. It takes a brief ACCESS EXCLUSIVE lock on public.jobs,
-- which is why this file is applied outside a busy ingest window; the backfill below does not need the same window.
drop trigger if exists trg_jobs_search_vector_update on public.jobs;
create trigger trg_jobs_search_vector_update
  before insert or update of title, company, description, location on public.jobs
  for each row execute function public.jobs_search_vector_update();

-- ============================================================================
-- 4. The backfill: predicate-driven, not a ctid cursor
-- ============================================================================
-- A cursor on ctid can skip rows, because the update moves the tuple to a new ctid: a run would report complete over
-- rows it never touched. The work-set predicate shrinks as rows are fixed, so repeated calls converge and a stop is
-- resumable by construction. ctid is used only to order rows inside one batch.
--
-- Batches of 2,000 with a 200 ms pause by default, and it returns how many rows it fixed, so an operator calls it until
-- it returns 0:
--   select public.jobs_backfill_search_vector_location(10);   -- repeat until 0
-- It is not run by this migration: 888,422 rows is not a migration step, and this file does not need the window.
create or replace function public.jobs_backfill_search_vector_location(
  p_batch_size  integer default 2000,
  p_pause_ms    integer default 200,
  p_max_batches integer default 10
)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_total bigint := 0;
  v_rows  integer := 0;
  v_batch integer := 0;
begin
  loop
    exit when v_batch >= greatest(coalesce(p_max_batches, 10), 0);

    with batch as (
      select j.ctid
        from public.jobs j
       where j.location is not null
         and btrim(j.location) <> ''
         and to_tsvector('english', j.location) <> ''::tsvector
         and not (j.search_vector @@ plainto_tsquery('english', j.location))
       order by j.ctid
       limit greatest(coalesce(p_batch_size, 2000), 1)
    )
    -- Same expression as the trigger's, built with j instead of NEW. See the note under the function above: the two are
    -- duplicated on purpose and must be edited together.
    update public.jobs j
       set search_vector =
                setweight(to_tsvector('english', coalesce(j.title, '')), 'A')
             || setweight(to_tsvector('english', coalesce(j.company, '')), 'B')
             || setweight(to_tsvector('english', coalesce(j.description, '')), 'C')
             || setweight(to_tsvector('english', coalesce(j.location, '')), 'D')
      from batch
     where j.ctid = batch.ctid;

    get diagnostics v_rows = row_count;
    v_total := v_total + v_rows;
    v_batch := v_batch + 1;
    exit when v_rows = 0;
    if p_pause_ms is not null and p_pause_ms > 0 then
      perform pg_sleep(p_pause_ms / 1000.0);
    end if;
  end loop;

  return v_total;
end;
$function$;

-- ============================================================================
-- 5. The verification, callable so it is a number rather than a claim
-- ============================================================================
--   missing_location_lexemes  rows whose location implies lexemes their vector does not carry. Must fall to 0.
--   empty_vector              rows with no vector at all. Must not move: it is a property of the row, not of this file.
-- The column this whole file is about may not exist in a database built from migrations alone: search_vector is added
-- by 20261001_filter_upgrades.sql, and a replay that skips a migration before it reaches here without one. This
-- function's body is SQL, so Postgres resolves `j.search_vector` when the function is created - unlike the plpgsql
-- bodies above, which are only resolved when they run - and the missing column would fail the whole replay rather than
-- this one statement. There is nothing to verify where there is no vector, so say so and skip.
do $gate$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'jobs'
       and column_name = 'search_vector'
  ) then
    raise notice 'jobs_search_vector_location_gaps not created: public.jobs has no search_vector column in this database';
    return;
  end if;

  execute $create$
create or replace function public.jobs_search_vector_location_gaps()
returns table (missing_location_lexemes bigint, empty_vector bigint)
language sql
stable
security definer
set search_path to 'public'
as $function$
  select count(*) filter (
           where j.location is not null
             and btrim(j.location) <> ''
             and to_tsvector('english', j.location) <> ''::tsvector
             and not (j.search_vector @@ plainto_tsquery('english', j.location))
         )::bigint as missing_location_lexemes,
         count(*) filter (where j.search_vector is null or j.search_vector = ''::tsvector)::bigint as empty_vector
    from public.jobs j;
$function$;

revoke all on function public.jobs_backfill_search_vector_location(integer, integer, integer) from public, anon, authenticated;
grant  execute on function public.jobs_backfill_search_vector_location(integer, integer, integer) to service_role;
revoke all on function public.jobs_search_vector_location_gaps() from public, anon, authenticated;
grant  execute on function public.jobs_search_vector_location_gaps() to service_role;
  $create$;
end
$gate$;

