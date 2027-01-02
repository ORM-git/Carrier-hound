-- ============================================================================
-- Migration: 20261202c_revoke_trigger_fns_execute.sql
-- Purpose:   touch_job_last_seen and merge_job_by_dedupe_priority are trigger functions that anon and authenticated
--            could execute directly (2 Dec 2026 audit, block C). Trigger functions cannot be called as RPC, so the
--            exposure was low, but nothing needs the grant.
-- Status:    APPLIED on prod 2026-12-24 12:04, and verified: before that the grant was still present, so the 2 Dec
--            run recorded here did not land. Idempotent: re-running changes nothing. The function
--            merge_job_by_dedupe_priority() still exists; dropping it is the owner's call (20261221c, 27 Dec batch).
-- Effect:    Postgres checks EXECUTE only when a trigger is created, not when it fires, so writes to public.jobs keep
--            working. Only functions that RETURN trigger are touched.
-- Rollback:  GRANT EXECUTE ON FUNCTION public.touch_job_last_seen() TO PUBLIC, anon, authenticated;
-- ============================================================================
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('merge_job_by_dedupe_priority', 'touch_job_last_seen')
      and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;
