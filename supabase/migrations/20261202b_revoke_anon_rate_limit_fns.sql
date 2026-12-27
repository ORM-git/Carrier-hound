-- ============================================================================
-- Migration: 20261202b_revoke_anon_rate_limit_fns.sql
-- Purpose:   check_rate_limit was granted to anon/authenticated (20261020_rate_limits.sql:87), so any visitor could
--            call it with arbitrary keys and exhaust another user's or IP's bucket. The app only calls it through the
--            service-role client (src/lib/api/sharedRateLimit.ts:35-39). cleanup_expired_rate_limits is
--            SECURITY DEFINER with default PUBLIC execute. touch_job_last_seen is handled in 20261202c.
-- Status:    check_rate_limit and cleanup_expired_rate_limits already showed no anon/authenticated execute in the 2 Dec audit; this makes the repo match. Idempotent.
-- Effect:    Additive hardening. Service role keeps execute. Triggers are unaffected (they run as the table owner).
-- Rollback:  GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO anon, authenticated;
-- ============================================================================
do $$
begin
  if to_regprocedure('public.check_rate_limit(text,integer,integer)') is not null then
    revoke all on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
    grant execute on function public.check_rate_limit(text, integer, integer) to service_role;
  end if;
  if to_regprocedure('public.cleanup_expired_rate_limits()') is not null then
    revoke all on function public.cleanup_expired_rate_limits() from public, anon, authenticated;
    grant execute on function public.cleanup_expired_rate_limits() to service_role;
  end if;
end $$;
