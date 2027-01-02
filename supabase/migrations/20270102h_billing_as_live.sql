-- 20270102h_billing_as_live.sql
-- Status: RUNNING IN PRODUCTION ALREADY - this file records it. Every statement below finds its work done there and changes
-- nothing. It brings a database built from the repo to what production's ten billing tables are.
-- Record: node scripts/record-migration.cjs 20270102h_billing_as_live.sql
--
-- Why (row 284): production's billing was changed by hand and the repo never recorded it. Read on 2 Jan 2027 and compared
-- item by item with a database built from every migration. What differed, and is recorded here:
--   columns   payment_orders.updated_at, failure_code, failure_reason (21 columns there, 18 here)
--             webhook_events.payload, entity_id, order_id, payment_id, subscription_id, amount_paise, status
--             (11 columns there, 4 here - the widest gap of the ten tables)
--   index     one open offer order per READER, offer and plan. Without the reader, one reader's order refused everyone else
--             on the same offer (docs/proposed/executable/20261220a_payment_order_offer_index_user_scope.sql)
--   index     one paid wheel order per reader
--   policy    subscriptions_owner_select is gone; "Users can view own subscription" has the same rule
--   function  the three-argument consume_addon_set is gone; the app calls the five-argument one
--   access    anon and authenticated can't run the four quota functions, and anon can't insert into seven billing tables
--   prices    weekly 299, monthly 499, quarterly 1,079. A rebuild priced them 499, 799 and 1,799
--
-- Left out on purpose:
--   subscriptions carries two unique indexes on user_id - the constraint subscriptions_user_unique and
--   idx_subscriptions_user_id_unique from 20261103f. They enforce the same thing, so production holds a redundant one.
--   Nothing here drops either: dropping a unique index on a live table is a decision, not a record. Listed so the
--   comparison query does not report it as an unexplained difference.
--   The repo is ahead in two places, and production can catch up instead. 20261106g drops idx_subscriptions_user_id, a
--   duplicate of the unique index, and 20261112b gives purge_operational_logs a 30 s limit. Production has neither change.
--   Eight functions differ in text alone: Windows line endings, and comments in two of them. The code is the same.
--
-- scripts/compare-billing-schema.ts makes the query that finds differences like these.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS failure_code text,
  ADD COLUMN IF NOT EXISTS failure_reason text;
-- webhook_events is the widest gap of the ten: production holds 11 columns, a database built from
-- 20261019_webhook_events.sql holds four (event_id, provider, event_type, processed_at). The other seven are here.
ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS payload jsonb,
  ADD COLUMN IF NOT EXISTS entity_id text,
  ADD COLUMN IF NOT EXISTS order_id text,
  ADD COLUMN IF NOT EXISTS payment_id text,
  ADD COLUMN IF NOT EXISTS subscription_id text,
  ADD COLUMN IF NOT EXISTS amount_paise integer,
  ADD COLUMN IF NOT EXISTS status text;

DO $$
BEGIN
  IF (SELECT pg_get_indexdef(to_regclass('public.payment_orders_one_open_order_per_offer_plan'))) NOT LIKE '%(user_id, offer_id, plan_code)%' THEN
    DROP INDEX public.payment_orders_one_open_order_per_offer_plan;
  END IF;
END;
$$;
CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_one_open_order_per_offer_plan
  ON public.payment_orders (user_id, offer_id, plan_code)
  WHERE offer_id IS NOT NULL AND status IN ('created', 'paid');

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_one_wheel_order_per_user
  ON public.payment_orders (user_id)
  WHERE status = 'paid' AND offer_id IS NOT NULL AND promo_code_id IS NULL;

DROP POLICY IF EXISTS "subscriptions_owner_select" ON public.subscriptions;

DROP FUNCTION IF EXISTS public.consume_addon_set(uuid, text, text);

REVOKE ALL ON FUNCTION public.consume_addon_set(uuid, text, text, int, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_plan_set(uuid, text, text, timestamptz, int, int, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_plan_usage_result(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_plan_or_addon_set(uuid, text, text) FROM PUBLIC, anon, authenticated;

REVOKE INSERT ON public.addon_packs, public.dunning_logs, public.payment_orders, public.plan_usage_events, public.plans,
  public.subscriptions, public.user_addon_credits FROM anon;

UPDATE public.plans p SET price_paise = live.price_paise
  FROM (VALUES ('weekly', 29900), ('monthly', 49900), ('quarterly', 107900)) AS live (code, price_paise)
 WHERE p.code = live.code AND p.price_paise <> live.price_paise;

COMMIT;

-- Read-only check, before and after: run `npx tsx scripts/compare-billing-schema.ts` in the repo and run the query it prints.
--
-- ROLLBACK
-- NOTE: manual restore only, and never in production, where all of this was in place before the file was written.
-- On a database built from the repo, rebuild it without this file.
