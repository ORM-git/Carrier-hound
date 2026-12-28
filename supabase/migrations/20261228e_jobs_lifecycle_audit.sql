-- ============================================================================
-- Migration: 20261228e_jobs_lifecycle_audit.sql
-- Purpose:   Make the job audit trail live. public.job_lifecycle_events has
--            carried the right vocabulary since it was created (seen, expired,
--            reposted, reactivated, deleted) but only archive_expired_jobs has
--            ever written to it: 6 rows, all 'deleted', all on 2026-12-21.
--            Every other way a row leaves the active set is unrecorded, so no
--            query can answer "what left the active set, by source, in this
--            window". This migration makes that question one index scan.
--
-- Measured before writing it (2026-12-28, production):
--   status 'active' 733,460, 'expired' 155,043, and is_active = false on
--   exactly the expired ones. closed_at is set on 853 rows, expired_at on
--   749,638, most of those future-dated on active rows. Of the expired rows,
--   154,204 carry NO expired_at at all against 839 that do: the dominant path
--   flips the flags and writes no timestamp, which is why the UPDATE trigger
--   below keys on the flags and not on the timestamps.
--   reposted_at is non-null on 0 rows and repost_count > 0 on 0 rows, so there
--   is no repost signal in the data and v1 does not try to record one.
--
-- Shape, decided 28 Dec 2026:
--   * One trigger on the table, not eight instrumented call sites: cleanup,
--     the ingest disappearance path, expireJobIds, closeVerdict,
--     expire-dead-links, the dedupe merge and archive_expired_jobs all mutate
--     jobs, and a trigger sees every one of them plus any hand-run SQL.
--   * Column list plus a WHEN clause is the cost control. An ordinary ingest
--     touch sets last_seen_at only and does not fire the trigger at all; the
--     search_vector backfill sets search_vector only and does not fire it.
--   * A transition row per transition, at most two per UPDATE: expired,
--     reactivated, closed. Not one row per touch.
--   * AFTER DELETE as well, because 855 of the 896 rows that left the active
--     set between 19:33 and 22:18 on 27 Dec carry no timestamp anywhere.
--   * SECURITY DEFINER owned by postgres: service_role has only SELECT on the
--     table and the table has RLS on with no policies, so the definer function
--     is both the narrow grant and the way past the missing policies.
--
-- Known consequence: archive_expired_jobs writes its own 'deleted' row, so an
-- archived row now gets two, one with actor automation:archive_expired_jobs and
-- one with actor trigger:jobs_lifecycle_audit. They are distinguishable and the
-- path has run 8 times ever; reconciling it is a separate card.
-- ============================================================================

-- 1. provenance and the source the question needs
alter table public.job_lifecycle_events add column if not exists source_id text;
alter table public.job_lifecycle_events
  add column if not exists origin text not null default 'fetch'
  constraint job_lifecycle_events_origin_check check (origin in ('fetch','trigger'));

-- 2. kinds: 'closed' joins the list
alter table public.job_lifecycle_events drop constraint if exists job_lifecycle_events_kind_check;
alter table public.job_lifecycle_events add constraint job_lifecycle_events_kind_check
  check (kind = any (array['seen','expired','closed','reposted','reactivated','deleted']));

-- 3. the fetch path keeps its evidence guarantee; trigger rows are exempt by origin
alter table public.job_lifecycle_events drop constraint if exists job_lifecycle_events_check;
alter table public.job_lifecycle_events add constraint job_lifecycle_events_expired_evidence
  check (kind <> 'expired' or cardinality(evidence_fetch_ids) > 0 or origin = 'trigger');

-- 4. 'deleted' still needs an actor; other kinds may now carry one
alter table public.job_lifecycle_events drop constraint if exists job_lifecycle_events_check1;
alter table public.job_lifecycle_events add constraint job_lifecycle_events_deleted_actor
  check (kind <> 'deleted' or actor is not null);

-- 5. the index the question needs: what left, by source, in a window
create index if not exists job_lifecycle_events_source_at_idx
  on public.job_lifecycle_events (source_id, at desc);

-- 6. the UPDATE trigger function
create or replace function public.jobs_lifecycle_audit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_before jsonb;
begin
  v_before := jsonb_build_object(
    'status', old.status,
    'is_active', old.is_active,
    'posted_at', old.posted_at,
    'expires_at', old.expires_at,
    'closed_at', old.closed_at,
    'last_seen_at', old.last_seen_at);

  if old.is_active is distinct from new.is_active then
    if new.is_active then
      insert into public.job_lifecycle_events (version, job_id, kind, at, actor, note, before, source_id, origin)
      values ('1', new.id, 'reactivated', now(), null, 'trigger: is_active false to true', v_before, new.source_id, 'trigger');
    else
      insert into public.job_lifecycle_events (version, job_id, kind, at, actor, note, before, source_id, origin)
      values ('1', new.id, 'expired', now(), null, 'trigger: is_active true to false', v_before, new.source_id, 'trigger');
    end if;
  elsif old.status is distinct from new.status then
    if new.status = 'expired' then
      insert into public.job_lifecycle_events (version, job_id, kind, at, actor, note, before, source_id, origin)
      values ('1', new.id, 'expired', now(), null, 'trigger: status to expired', v_before, new.source_id, 'trigger');
    else
      insert into public.job_lifecycle_events (version, job_id, kind, at, actor, note, before, source_id, origin)
      values ('1', new.id, 'reactivated', now(), null, 'trigger: status to ' || new.status, v_before, new.source_id, 'trigger');
    end if;
  end if;

  if old.closed_at is null and new.closed_at is not null then
    insert into public.job_lifecycle_events (version, job_id, kind, at, actor, note, before, source_id, origin)
    values ('1', new.id, 'closed', now(), null, 'trigger: closed_at set', v_before, new.source_id, 'trigger');
  end if;

  return null;
end;
$function$;

-- 7. the DELETE trigger function
create or replace function public.jobs_lifecycle_audit_delete()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  insert into public.job_lifecycle_events (version, job_id, kind, at, actor, note, before, source_id, origin)
  values ('1', old.id, 'deleted', now(), 'trigger:jobs_lifecycle_audit', 'trigger: row deleted',
          jsonb_build_object(
            'status', old.status,
            'is_active', old.is_active,
            'posted_at', old.posted_at,
            'expires_at', old.expires_at,
            'closed_at', old.closed_at,
            'last_seen_at', old.last_seen_at),
          old.source_id, 'trigger');
  return null;
end;
$function$;

-- 8. the triggers
drop trigger if exists trg_jobs_lifecycle_audit on public.jobs;
create trigger trg_jobs_lifecycle_audit
  after update of is_active, status, closed_at on public.jobs
  for each row
  when ( old.is_active is distinct from new.is_active
      or old.status    is distinct from new.status
      or (old.closed_at is null and new.closed_at is not null) )
  execute function public.jobs_lifecycle_audit();

drop trigger if exists trg_jobs_lifecycle_audit_delete on public.jobs;
create trigger trg_jobs_lifecycle_audit_delete
  after delete on public.jobs
  for each row execute function public.jobs_lifecycle_audit_delete();

-- 9. grants, as the repo's policy requires for every function it creates
revoke all on function public.jobs_lifecycle_audit() from public, anon, authenticated;
grant  execute on function public.jobs_lifecycle_audit() to service_role;
revoke all on function public.jobs_lifecycle_audit_delete() from public, anon, authenticated;
grant  execute on function public.jobs_lifecycle_audit_delete() to service_role;
