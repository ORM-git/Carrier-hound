-- Migration: 20261204c_payment_orders_offer_link.sql
-- Description: links a payment order to the first-payment pricing offer it used, and allows only ONE non-failed
--   order per offer. Closes the double-use race (two tabs, two offer orders from one offer).
-- Status:      NOT APPLIED - owner applies in the Supabase SQL editor AFTER 20261204a (pricing_offers) and
--              BEFORE the code release that sends offerId, then records with
--              node scripts/record-migration.cjs 20261204c_payment_orders_offer_link
-- Effect:      payment_orders.offer_id (nullable). Partial unique index over (offer_id) for status created/paid.
--              A failed or expired order frees the offer so the user can retry inside the offer window.
-- Safety:      guarded and idempotent; existing rows get NULL and are unaffected.

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.pricing_offers') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: apply 20261204a_pricing_offers.sql first (public.pricing_offers missing)';
  END IF;
  IF to_regclass('public.payment_orders') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: public.payment_orders missing';
  END IF;
END $$;

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS offer_id uuid REFERENCES public.pricing_offers(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_one_open_order_per_offer
  ON public.payment_orders (offer_id)
  WHERE offer_id IS NOT NULL AND status IN ('created', 'paid');

COMMIT;

-- Post-apply verification:
-- SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='payment_orders' AND column_name='offer_id';
-- SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='payment_orders_one_open_order_per_offer';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
-- NOTE: rollback drops the index and the column; offer links on existing orders are lost, orders themselves stay.
--   BEGIN;
--   DROP INDEX IF EXISTS public.payment_orders_one_open_order_per_offer;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS offer_id;
--   COMMIT;
-- ============================================================================
