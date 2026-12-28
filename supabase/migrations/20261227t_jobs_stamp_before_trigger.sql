-- ============================================================================
-- Migration: 20261227t_jobs_stamp_before_trigger.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20261227t_jobs_stamp_before_trigger
--
-- The same stamp, moved before the write instead of after it.
--
-- WHY. 20261227c installed `jobs_stamp_last_seen_on_close` as an AFTER trigger whose body runs up to two
-- single-row UPDATEs against the row that just changed: the conditional `set last_seen_at = v_seen`, then
-- an unconditional `set closed_at = now() where j.id = new.id`. On the 15,082-row close swing that is
-- 15,082 extra row versions, each with its own WAL record and its own primary-key probe. Worse,
-- `last_seen_at` carries an index (`jobs_last_seen_at_idx`, schema.generated.sql:315), so that update
-- cannot be HOT: it leaves a dead index entry per row as well as a dead tuple. The `closed_at` update can
-- be HOT because that column carries no index. In statement terms a 10,000-row cleanup page issues 10,000
-- extra UPDATE statements inside the same transaction.
--
-- WHAT THIS IS. The identical decisions, taken on NEW before the row is written: no extra row versions,
-- no extra statements, no dead tuples, no dead index entries. The conditional null-source guard, the
-- board-clock comparison and the "a reopen clears the stamp" rule are all unchanged - the AFTER body's
-- three writes become three assignments.
--
-- return new, NOT return null. This is the line that must not be "tidied". The body it replaces returns
-- null deliberately, because an AFTER trigger's return value is ignored. A BEFORE trigger's is not: a
-- trigger that returns null skips the operation and THE ROW DISAPPEARS. Every branch of this function
-- returns new, including the null-source guard, which now means "write the row unchanged".
--
-- WHAT DOES NOT CHANGE. The trigger name, the `update of is_active` column list, the
-- `when (old.is_active is distinct from new.is_active)` clause, the security-definer body, the pinned
-- search_path, and the ACL. The function is replaced with create or replace, so its ACL survives: a
-- drop-and-recreate would need the revoke and grant below to come back with it, and the revoke is kept
-- anyway so this file is correct on a database built from scratch.
--
-- NO COLUMN, NO BACKFILL, NO INDEX. closed_at and its comment were installed by 20261227c and are
-- untouched here.
--
-- ROLLBACK
-- -------
-- Put the AFTER body back, then the AFTER trigger - both are in 20261227c_jobs_closed_at.sql, and
-- re-running that file's function and trigger statements is the whole undo:
--   create or replace function public.stamp_job_last_seen_on_close() ... (the 20261227c body, returning null);
--   create or replace trigger jobs_stamp_last_seen_on_close
--     after update of is_active on public.jobs
--     for each row
--     when (old.is_active is distinct from new.is_active)
--     execute function public.stamp_job_last_seen_on_close();
-- Nothing here changes data, so there is no data to restore. A row stamped by this version carries the
-- same closed_at the AFTER version would have written; the two differ in cost, not in outcome.
-- ============================================================================

create or replace function public.stamp_job_last_seen_on_close()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_seen timestamptz;
begin
  -- Unchanged guard, new meaning: return new writes the row as it came in. Returning null here would
  -- delete it, which is why this is not the AFTER body's `return null`.
  if new.source_id is null then
    return new;
  end if;

  -- A reopen clears the stamp: closed_at is not null must mean closed now. Without this the column would
  -- answer "closed once", and a reader filtering on it would count live rows as closed.
  if new.is_active is true then
    new.closed_at := null;
    return new;
  end if;

  select b.seen_at into v_seen
    from public.job_board_seen b
   where b.source_id = new.source_id;

  if v_seen is not null and (new.last_seen_at is null or new.last_seen_at < v_seen) then
    new.last_seen_at := v_seen;
  end if;

  -- The transition this trigger exists for. Unconditional: the row closed, whatever the board's clock says.
  new.closed_at := now();

  return new;
end;
$$;

revoke all on function public.stamp_job_last_seen_on_close() from public, anon, authenticated;
grant execute on function public.stamp_job_last_seen_on_close() to service_role;

create or replace trigger jobs_stamp_last_seen_on_close
  before update of is_active on public.jobs
  for each row
  when (old.is_active is distinct from new.is_active)
  execute function public.stamp_job_last_seen_on_close();
