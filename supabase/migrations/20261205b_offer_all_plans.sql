-- Migration: 20261205b_offer_all_plans.sql
-- Description: Owner decision 5 Dec 2026 18:56 - a claimed spin discount applies to ALL THREE plans:
--   within the 10-minute window each plan (weekly, monthly, quarterly) can be bought once at the
--   discounted first-period price. Two changes:
--   1. get_pricing_offer.consumed now means "had a paid order BEFORE the offer was issued" (wheel
--      eligibility: first-time payers only, unchanged). Purchases made WITH the offer inside its
--      window no longer consume it, so the remaining plans stay discounted until expiry.
--   2. payment_orders uniqueness moves from one-order-per-offer to one-open-order-per-(offer, plan),
--      so the three discounted plan checkouts can coexist; a second order for the SAME plan from the
--      same offer is still impossible.
-- Status:    APPLIED - exact apply date not recorded.
--            public.schema_migrations holds a row for this file, backfilled 2026-12-28 from
--            production evidence (index payment_orders_one_open_order_per_offer_plan exists). Its
--            applied_at is the backfill time, not the apply time.
--            Its checksum, sha256 f19f190d451f0494088b4b86cc229fc8f9b44f028f9d768de6a23afc06052fce,
--            is this file's hash at backfill time. Correcting this header changed the file's
--            sha256, so the two no longer match; the edit is comment-only and no executable line
--            changed.
--            The earlier header said the file was not applied. The evidence above says otherwise,
--            so it was either written before the apply or never updated; either way it is wrong
--            now.
-- Safety:    additive/narrowing; existing rows unaffected. Apply BEFORE or WITH the code release.

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

-- Preflight: 20261204a (pricing_offers) and 20261204c (payment_orders.offer_id) must be applied.
DO $$
BEGIN
  IF to_regclass('public.pricing_offers') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: apply 20261204a_pricing_offers.sql first (public.pricing_offers missing)';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'payment_orders' AND column_name = 'offer_id'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: apply 20261204c_payment_orders_offer_link.sql first (payment_orders.offer_id missing)';
  END IF;
END $$;

-- 1. One open (created/paid) order per offer PER PLAN (was: per offer).
DROP INDEX IF EXISTS public.payment_orders_one_open_order_per_offer;
CREATE UNIQUE INDEX payment_orders_one_open_order_per_offer_plan
  ON public.payment_orders (offer_id, plan_code)
  WHERE offer_id IS NOT NULL AND status IN ('created', 'paid');

-- 2. consumed = paid order before the offer was issued (eligibility), not any paid order ever.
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
         exists (select 1 from public.payment_orders po
                 where po.user_id = o.user_id and po.status = 'paid' and po.created_at < o.issued_at)
  from public.pricing_offers o
  where o.user_id = p_user_id;
$$;

revoke all on function public.get_pricing_offer(uuid) from public, anon, authenticated;
grant execute on function public.get_pricing_offer(uuid) to service_role;

COMMIT;

-- Post-apply verification:
-- SELECT indexname FROM pg_indexes WHERE schemaname='public' AND tablename='payment_orders' AND indexname LIKE 'payment_orders_one_open_order%';
--   expect: payment_orders_one_open_order_per_offer_plan (old per-offer index gone)
-- SELECT proname, prosrc FROM pg_proc WHERE proname = 'get_pricing_offer';
--   expect the source to contain "created_at < o.issued_at"

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   BEGIN;
--   SET LOCAL statement_timeout = '10s';
--   SET LOCAL lock_timeout = '5s';
--   DROP INDEX IF EXISTS public.payment_orders_one_open_order_per_offer_plan;
--   CREATE UNIQUE INDEX payment_orders_one_open_order_per_offer
--     ON public.payment_orders (offer_id)
--     WHERE offer_id IS NOT NULL AND status IN ('created', 'paid');
--   create or replace function public.get_pricing_offer(p_user_id uuid)
--   returns table (id uuid, plan_code text, percent integer, issued_at timestamptz, expires_at timestamptz,
--                  server_now timestamptz, expired boolean, consumed boolean)
--   language sql stable security invoker set search_path = public as $$
--     select o.id, o.plan_code, o.percent, o.issued_at, o.expires_at, now(),
--            o.expires_at <= now(),
--            exists (select 1 from public.payment_orders po where po.user_id = o.user_id and po.status = 'paid')
--     from public.pricing_offers o where o.user_id = p_user_id;
--   $$;
--   revoke all on function public.get_pricing_offer(uuid) from public, anon, authenticated;
--   grant execute on function public.get_pricing_offer(uuid) to service_role;
--   COMMIT;
-- ============================================================================
