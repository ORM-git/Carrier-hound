-- Previous body of public.jobs_lifecycle_audit(), saved 2026-12-28 before replacing it with
-- 20261228i_jobs_lifecycle_audit_precedence.sql. md5 of pg_get_functiondef on production was
-- 803990ac7fa6eb9b3e7f31c1ab816e77. This body writes one row per matched kind, so a single
-- UPDATE that set is_active = false and closed_at together wrote two rows.
CREATE OR REPLACE FUNCTION public.jobs_lifecycle_audit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
