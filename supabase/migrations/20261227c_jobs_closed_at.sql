-- ============================================================================
-- Migration: 20261227c_jobs_closed_at.sql
-- Status:    APPLIED 2026-12-27 - ledger sha256 a1a73bb96ddec2df75d2ad0c4da1b7a047add9a7f4680487b33d233cd41268d1
--            The earlier revision said NOT APPLIED and was true when it was written:
--            the file was applied afterwards and recorded in public.schema_migrations
--            under that sha. The only thing wrong here was the header.
--   node scripts/record-migration.cjs 20261227c_jobs_closed_at
--
-- One column: when a job closed.
--
-- WHY. The corpus fell 15,082 active rows between 2026-12-26T23:38Z and 2026-12-27T02:10Z, ten times the
-- rate of the hours before it, and nothing in the schema could say when those rows closed or what closed
-- them. jobs has no updated_at; job_lifecycle_events holds six rows ever, all from 21 Dec; there is no
-- audit trigger; and stamp_job_last_seen_on_close() sets last_seen_at from job_board_seen.seen_at, which
-- is when the board last saw the job, not when we closed it. The transition itself was not stored.
--
-- WHAT THIS IS. closed_at, written by the trigger that already fires on the transition - no second
-- trigger, and nothing else in the close path changes. The trigger's WHEN clause widens from
-- "old true and new false" to "is distinct from", so the same trigger sees a reopen too and clears the
-- stamp: closed_at is not null means closed now, not closed once. A row that reopens and closes again
-- carries the later close, which is the fact a reader asking "what closed in this window" wants.
--
-- NO BACKFILL. Rows closed before this migration keep null, and that is the correct value: we do not know
-- when they closed, and a date derived from last_seen_at would be a plausible number that is not the
-- answer. null reads as "closed before we recorded closes", which is true.
--
-- NOT expired_at. jobs.expired_at (20261225c) is written by the expiry paths and answers a different
-- question: when did this row become ineligible. A board drop, a cleanup sweep and a 404 all close a row
-- without expiring it, and an expiry can be reversed by a re-fetch. This column answers "when did the row
-- stop being active", which is the question the 15,082 rows raised.
--
-- COST. One timestamptz per closed row, one assignment per close. No index: the query that matters is
-- "what closed in this window", which is a range scan a caller can add an index for when it exists.
--
-- PROVENANCE. Production's body was read back with pg_get_functiondef on 27 Dec 2026 and matches
-- docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql line for line - same declare
-- block, same null-source guard, same select keyed by source_id, same conditional update, same return
-- null; only whitespace and the $function$ quoting differ. So this migration carries production's body,
-- not a proposal's, and the two additions below are the only changes.
--
-- ACL. The body is replaced with create or replace, never dropped and recreated, so the function's ACL
-- survives untouched: production's proacl is postgres=X/postgres | service_role=X/postgres, and
-- has_function_privilege is false for anon and authenticated today. A drop-and-recreate would need the
-- revoke below to come back with it, or it would re-open a function that is currently not callable by
-- anon. The revoke is kept in this file anyway, and the service_role grant production already has is stated
-- explicitly, so the file is correct on a fresh database and a no-op in production.
--
-- return null, not return new, is deliberate and unchanged: this is an AFTER trigger, the return value
-- is ignored, and "fixing" it would make this migration look bigger than it is.
--
-- Rollback (manual):
--   drop trigger if exists jobs_stamp_last_seen_on_close on public.jobs;
--   then restore the previous function body from
--   docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql (the body production runs today);
--   alter table public.jobs drop column if exists closed_at;
-- ============================================================================

alter table public.jobs add column if not exists closed_at timestamptz;

comment on column public.jobs.closed_at is
  'When this row went from active to inactive, stamped by jobs_stamp_last_seen_on_close. Null means the row '
  'is active, or it closed before 27 Dec 2026 and the transition was not recorded.';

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

  -- A reopen clears the stamp: closed_at is not null must mean closed now. Without this the column would
  -- answer "closed once", and a reader filtering on it would count live rows as closed.
  if new.is_active is true then
    update public.jobs j
       set closed_at = null
     where j.id = new.id
       and j.closed_at is not null;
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

  -- The transition this trigger exists for. Unconditional: the row closed, whatever the board's clock says.
  update public.jobs j
     set closed_at = now()
   where j.id = new.id;

  return null;
end;
$$;

revoke all on function public.stamp_job_last_seen_on_close() from public, anon, authenticated;
-- Production's proacl is postgres=X/postgres | service_role=X/postgres, so service_role can execute it today. The
-- proposed file never granted that explicitly, which means it comes from somewhere this file cannot see; stating it
-- here makes the file correct on a database built from scratch as well as a no-op in production, where the ACL
-- already carries it and create-or-replace preserves it.
grant execute on function public.stamp_job_last_seen_on_close() to service_role;

create or replace trigger jobs_stamp_last_seen_on_close
  after update of is_active on public.jobs
  for each row
  when (old.is_active is distinct from new.is_active)
  execute function public.stamp_job_last_seen_on_close();
