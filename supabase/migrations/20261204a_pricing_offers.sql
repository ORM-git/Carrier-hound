-- ============================================================================
-- Migration: 20261204a_pricing_offers.sql
-- Purpose:   Server-issued, single-per-user pricing-page offer (percent off the first Monthly one-time order).
--            The server picks the percent and the expiry; the client only displays them. Validated again by
--            POST /api/billing/razorpay/order before the amount is computed.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261204a_pricing_offers
-- Notes:     Additive: one new table and two functions. Service role only (RLS on, no policies, no grants to
--            anon/authenticated). One offer per user ever (unique user_id). Until applied, the offer route returns
--            503 and the order route refuses any request that names an offer (it never charges the full price
--            for an offer the user was shown).
-- Rollback:  DROP FUNCTION IF EXISTS public.issue_pricing_offer(uuid, integer, integer);
--            DROP FUNCTION IF EXISTS public.get_pricing_offer(uuid);
--            DROP TABLE IF EXISTS public.pricing_offers;
-- ============================================================================

create table if not exists public.pricing_offers (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null unique references auth.users (id) on delete cascade,
  plan_code   text not null default 'monthly' check (plan_code = 'monthly'),
  percent     integer not null check (percent in (10, 15, 20, 30, 40, 50)),
  issued_at   timestamptz not null default now(),
  expires_at  timestamptz not null,
  constraint pricing_offers_expiry_after_issue check (expires_at > issued_at)
);

alter table public.pricing_offers enable row level security;
revoke all on public.pricing_offers from anon, authenticated;
grant select, insert on public.pricing_offers to service_role;

-- Current state of a user's offer. expired/consumed are computed with the database clock.
-- consumed = the user has ANY paid order (the offer is for the first payment only; later payments and renewals
-- are at the regular catalog price).
create or replace function public.get_pricing_offer(p_user_id uuid)
returns table (
  id uuid, plan_code text, percent integer, issued_at timestamptz, expires_at timestamptz,
  server_now timestamptz, expired boolean, consumed boolean
)
language sql
stable
security invoker
set search_path = public
as $$
  select o.id, o.plan_code, o.percent, o.issued_at, o.expires_at, now(),
         o.expires_at <= now(),
         exists (select 1 from public.payment_orders po where po.user_id = o.user_id and po.status = 'paid')
  from public.pricing_offers o
  where o.user_id = p_user_id;
$$;

-- Issue the user's one offer. Idempotent: a second call returns the existing row and never reissues.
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
  on conflict (user_id) do nothing;
  return query select * from public.get_pricing_offer(p_user_id);
end;
$$;

revoke all on function public.get_pricing_offer(uuid) from public, anon, authenticated;
revoke all on function public.issue_pricing_offer(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.get_pricing_offer(uuid) to service_role;
grant execute on function public.issue_pricing_offer(uuid, integer, integer) to service_role;
