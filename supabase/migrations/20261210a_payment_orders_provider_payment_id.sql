-- Migration: 20261210a_payment_orders_provider_payment_id.sql
-- Description: records the Razorpay payment that settled an order, so reconciliation, refunds and support can go from
--   a payment straight to its order. Today the payment id is stored nowhere and everything goes through the order id.
-- Status:      APPLIED in production on 2026-12-10 with the service role, and verified there: the three columns and
--              the partial unique index are live, 28 rows before and after with the same max(created_at), no row
--              rewritten, and the migration is recorded in schema_migrations. The recorded checksum is re-recorded
--              after this branch merges, because the comment edits since the apply changed the file hash.
-- Effect:      payment_orders.provider_payment_id text (nullable), provider_payment_method text (nullable),
--              provider_amount_paise integer (nullable). One unique index over provider_payment_id, non-null values only.
-- Safety:      guarded and idempotent; safe to re-run. All three columns are nullable with no default, so the table is
--              not rewritten and existing rows are untouched. Existing paid orders are filled by the backfill script,
--              not by this migration.
-- Locking:     the ADD COLUMN block takes ACCESS EXCLUSIVE for the catalog update only (no rewrite). The unique index
--              takes SHARE on payment_orders for the build, which blocks writes to that table while it builds. This
--              table holds one row per checkout attempt, so the build is a single short pass; both are milliseconds.

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.payment_orders') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: public.payment_orders missing';
  END IF;
END $$;

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS provider_payment_id text,
  ADD COLUMN IF NOT EXISTS provider_payment_method text,
  ADD COLUMN IF NOT EXISTS provider_amount_paise integer;

COMMENT ON COLUMN public.payment_orders.provider_payment_id IS
  'Razorpay payment id (pay_...): the payment that settled this order. Not the order id (order_...), which is provider_order_id.';
COMMENT ON COLUMN public.payment_orders.provider_payment_method IS
  'Payment method the provider reported on the captured payment (card, upi, netbanking, ...). NULL until a payment is captured.';
COMMENT ON COLUMN public.payment_orders.provider_amount_paise IS
  'Amount actually captured, in paise. amount_paise is what was requested; this is what the provider settled.';

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_provider_payment_id_key
  ON public.payment_orders (provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;

COMMIT;

-- Post-apply verification:
-- SELECT column_name, data_type, is_nullable FROM information_schema.columns
--   WHERE table_schema='public' AND table_name='payment_orders'
--     AND column_name IN ('provider_payment_id','provider_payment_method','provider_amount_paise');
-- SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='payment_orders_provider_payment_id_key';
-- SELECT count(*) FILTER (WHERE provider_payment_id IS NOT NULL) AS with_payment_id, count(*) AS total
--   FROM public.payment_orders WHERE status = 'paid';

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if the webhook change has to be pulled):
-- NOTE: drops the index and the three columns. Payment ids recorded on existing orders are lost; the orders themselves
--       stay. Revert the webhook first, or it will keep trying to write a column that no longer exists.
--   BEGIN;
--   DROP INDEX IF EXISTS public.payment_orders_provider_payment_id_key;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS provider_payment_id;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS provider_payment_method;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS provider_amount_paise;
--   COMMIT;
-- ============================================================================
