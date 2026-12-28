-- ==============================================================================
-- Migration: 20261207c_promo_codes.sql
-- Description: Typed promo codes (owner, 7 Dec 2026). A signed-in user types a code at checkout; the server
--   prices the order itself (percent off the FIRST payment of any of the three plans). One use per user per
--   code, no expiry, an admin can disable a code, rename it or regenerate its name. A promo code and the spin
--   offer are alternatives, never stacked.
--   1. promo_codes: the codes (service_role only).
--   2. payment_orders.promo_code_id: links an order to the code it used. A partial unique index allows one
--      non-failed promo order per user (any code), which makes "first payment only, once" a database guarantee. A failed or
--      expired order frees the code for a retry.
--   3. Seeds 6 codes at 40% (names generated once, change them any time in /admin/promo-codes).
-- Status:    APPLIED - exact apply date not recorded.
--            public.schema_migrations holds a row for this file, backfilled 2026-12-28 from
--            production evidence (table promo_codes exists). Its applied_at is the backfill time,
--            not the apply time.
--            Its checksum, sha256 a9c66525e4b65030a43dee0811e97c87278540211b703d365b332588fb617666,
--            is this file's hash at backfill time. Correcting this header changed the file's
--            sha256, so the two no longer match; the edit is comment-only and no executable line
--            changed.
--            The earlier header said the file was not applied. The evidence above says otherwise,
--            so it was either written before the apply or never updated; either way it is wrong
--            now.
--          Apply BEFORE the code release that sends promoCode. With no table the promo routes fail closed
--          (503) and normal checkout and the spin offer are unchanged.
-- Security: RLS on, no anon/authenticated policies, privileges for service_role only.
-- PRE:    select to_regclass('public.promo_codes');                                   -- expect null
--         select count(*) from information_schema.columns where table_schema='public' and table_name='payment_orders' and column_name='promo_code_id';  -- expect 0
--         select to_regclass('public.payment_orders');                                -- expect non-null
-- VERIFY: select to_regclass('public.promo_codes');                                   -- non-null
--         select code, percent, active from public.promo_codes order by code;        -- 6 seed rows, percent 40, active true
--         select has_table_privilege('authenticated','public.promo_codes','select');  -- false
--         select has_table_privilege('service_role','public.promo_codes','select');   -- true
--         select relrowsecurity from pg_class where oid = 'public.promo_codes'::regclass;  -- true
--         select indexname from pg_indexes where schemaname='public' and indexname='payment_orders_one_promo_order_per_user';  -- 1 row
-- ==============================================================================

BEGIN;

SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.payment_orders') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: public.payment_orders missing';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.promo_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  percent integer NOT NULL CHECK (percent IN (10, 15, 20, 30, 40, 50)),
  active boolean NOT NULL DEFAULT true,
  max_redemptions integer CHECK (max_redemptions IS NULL OR max_redemptions > 0),
  note text CHECK (note IS NULL OR char_length(note) <= 200),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_codes_code_format CHECK (code ~ '^[A-Z0-9-]{4,24}$'),
  CONSTRAINT promo_codes_code_key UNIQUE (code)
);

ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.promo_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.promo_codes TO service_role;

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS promo_code_id uuid REFERENCES public.promo_codes(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_one_promo_order_per_user
  ON public.payment_orders (user_id)
  WHERE promo_code_id IS NOT NULL AND status IN ('created', 'paid');

INSERT INTO public.promo_codes (code, percent, note) VALUES
  ('CM-7DPXU7MJ', 40, 'seed'),
  ('CM-D2KQ3FNV', 40, 'seed'),
  ('CM-EKV97EVQ', 40, 'seed'),
  ('CM-K9NDALGB', 40, 'seed'),
  ('CM-V4PWMN9Y', 40, 'seed'),
  ('CM-V6BCXXYY', 40, 'seed')
ON CONFLICT (code) DO NOTHING;

COMMIT;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone; orders themselves stay):
--   BEGIN;
--   DROP INDEX IF EXISTS public.payment_orders_one_promo_order_per_user;
--   ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS promo_code_id;
--   DROP TABLE IF EXISTS public.promo_codes;
--   COMMIT;
-- ============================================================================
