-- =============================================================================
-- Migration: 20261228i_jobs_lifecycle_audit_precedence.sql
--
-- One row per UPDATE, not one per matched kind.
--
-- The trigger trg_jobs_lifecycle_audit fires AFTER UPDATE OF is_active, status, closed_at with
-- a WHEN clause that is true if ANY of the three moved. The function as shipped then tested
-- is_active and closed_at in two separate IF blocks, so a single UPDATE that set
-- is_active = false AND closed_at = now() wrote TWO rows - an 'expired' and a 'closed' - for one
-- transition. Measured on 2026-12-28: 10 jobs, 20 trigger rows, two per job, all inside one
-- 8.1-second sweep over Oracle boards. Any count of "what left the active set" is double for a
-- trigger-written window, which is the exact question the table exists to answer.
--
-- The rule: give the kinds a precedence and write only the highest one.
--   expired  >  closed  >  reactivated
-- Nothing is lost by dropping the second row: the closed_at that arrived in the same statement
-- is in the `before` snapshot, which carries status, is_active, posted_at, expires_at, closed_at
-- and last_seen_at as they were before the UPDATE.
--
-- Rehearsed on 2026-12-28 inside a transaction that rolled back, on real rows, one shape each:
--   is_active true->false with closed_at set in the same statement  -> 1 row, kind expired
--   is_active false->true with closed_at cleared                    -> 1 row, kind reactivated
--   closed_at set alone, is_active and status unmoved               -> 1 row, kind closed
--
-- Rollback at the end of this file. The 20 existing double rows are reconciled separately,
-- not by this file.
-- =============================================================================

create or replace function public.jobs_lifecycle_audit()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $fn$
declare
  v_before jsonb;
  v_kind text;
  v_note text;
begin
  v_before := jsonb_build_object(
    'status', old.status,
    'is_active', old.is_active,
    'posted_at', old.posted_at,
    'expires_at', old.expires_at,
    'closed_at', old.closed_at,
    'last_seen_at', old.last_seen_at);

  -- Precedence: expired > closed > reactivated. Exactly one row per UPDATE.
  if (old.is_active is distinct from new.is_active and new.is_active is false)
     or (old.status is distinct from new.status and new.status = 'expired') then
    v_kind := 'expired';
    v_note := case when old.is_active is distinct from new.is_active
                   then 'trigger: is_active true to false'
                   else 'trigger: status to expired' end;
  elsif old.closed_at is null and new.closed_at is not null then
    v_kind := 'closed';
    v_note := 'trigger: closed_at set';
  elsif (old.is_active is distinct from new.is_active and new.is_active is true)
     or old.status is distinct from new.status then
    v_kind := 'reactivated';
    v_note := case when old.is_active is distinct from new.is_active
                   then 'trigger: is_active false to true'
                   else 'trigger: status to ' || new.status end;
  end if;

  if v_kind is null then
    return null;
  end if;

  insert into public.job_lifecycle_events
    (version, job_id, kind, at, actor, note, before, source_id, origin)
  values
    ('1', new.id, v_kind, now(), null, v_note, v_before, new.source_id, 'trigger');

  return null;
end;
$fn$;

-- The ACL, stated in the file rather than left to whatever the database already had. A CREATE OR
-- REPLACE does not reset a function's privileges, so production already reads
-- {postgres=X/postgres,service_role=X/postgres} for this function and anon/authenticated cannot
-- execute it - these two statements say that where the migration can be read, and are a no-op there.
revoke all on function public.jobs_lifecycle_audit() from public, anon, authenticated;
grant execute on function public.jobs_lifecycle_audit() to service_role;

-- ROLLBACK: restore the previous body, saved at
--   supabase/scripts/rollback-20261228i-prev-function-body.sql (md5 803990ac7fa6eb9b3e7f31c1ab816e77)
--
-- UNDO, run manually: re-apply that file. It is a CREATE OR REPLACE of public.jobs_lifecycle_audit(),
-- so re-applying it is the whole revert - no object is created by this migration that would need
-- dropping, and the trigger and the table are untouched by it.
-- NOTE: restoring the previous body re-introduces the double count - one row per matched kind - so a
-- window audited after the restore is double-counted again. That is the state this migration fixed.
