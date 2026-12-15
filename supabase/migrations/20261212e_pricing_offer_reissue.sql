-- ============================================================================
-- Migration: 20261212e_pricing_offer_reissue.sql
-- Purpose:   Let the spin wheel reissue a lapsed, unused offer instead of handing back a dead row.
--
-- Version:   Renumbered from 20261212a on 15 Dec 2026 - 20261212a_jobs_category_counts.sql holds that
--            prefix and is applied, while this file has never been applied. No production row names it.
--
--            Defect this closes (live, 12 Dec): pricing_offers allows one row per user, and
--            issue_pricing_offer was "on conflict do nothing". An offer lives 10 minutes, so a user who
--            spun and did not pay inside those 10 minutes could never obtain the discount again: every
--            later spin returned the expired row, which the page treats as a failure. The wheel stayed on
--            the page and could not deliver. cmfree1's row was issued 2026-12-07T15:04Z and expired at
--            15:14Z, and it was still the only row it could ever get.
--
--            Rules kept: one row per user, 10-minute window, 40 percent, first payment only. A row is only
--            rewritten when it has lapsed AND the user has no paid order, so a used offer can never come
--            back. An active row is left exactly as it is.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261212e_pricing_offer_reissue
-- Rollback:  re-run the issue_pricing_offer definition from 20261204a_pricing_offers.sql and
--            revoke update on public.pricing_offers from service_role;
-- ============================================================================

-- The reissue is an UPDATE through the function, which runs as the caller (service_role).
grant update on public.pricing_offers to service_role;

create or replace function public.issue_pricing_offer(p_user_id uuid, p_percent integer, p_minutes integer)
returns table (
  id uuid, plan_code text, percent integer, issued_at timestamptz, expires_at timestamptz,
  server_now timestamptz, expired boolean, consumed boolean
)
language plpgsql
security invoker
set search_path = public
as $$
begin
  if p_minutes is null or p_minutes < 1 or p_minutes > 1440 then
    raise exception 'invalid offer duration';
  end if;

  insert into public.pricing_offers (user_id, percent, expires_at)
  values (p_user_id, p_percent, now() + make_interval(mins => p_minutes))
  on conflict (user_id) do update
    set percent    = excluded.percent,
        issued_at  = now(),
        expires_at = excluded.expires_at
    where public.pricing_offers.expires_at <= now()
      and not exists (
        select 1 from public.payment_orders po
        where po.user_id = p_user_id and po.status = 'paid'
      );

  return query select * from public.get_pricing_offer(p_user_id);
end;
$$;

revoke all on function public.issue_pricing_offer(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.issue_pricing_offer(uuid, integer, integer) to service_role;
