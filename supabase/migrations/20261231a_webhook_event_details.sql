-- 20261231a_webhook_event_details.sql
-- Status: NOT APPLIED - staged for the keeper. Six nullable columns and three comments; no row, index, grant or existing
-- column changes. Record after applying: node scripts/record-migration.cjs 20261231a_webhook_event_details.sql
--
-- Why (owner, 31 Dec 2026): a webhook receipt said only "event X arrived". It now also says what the event was about:
-- ids, amount and status. Never the full body, which carries the buyer's email, phone and card details.
-- Deploy order does not matter: until these columns exist the webhook writes the receipt without them.
--
-- Rollback: the webhook goes back to the short receipt by itself.
--   ALTER TABLE public.webhook_events DROP COLUMN IF EXISTS entity_id, DROP COLUMN IF EXISTS order_id,
--     DROP COLUMN IF EXISTS payment_id, DROP COLUMN IF EXISTS subscription_id,
--     DROP COLUMN IF EXISTS amount_paise, DROP COLUMN IF EXISTS status;

ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS entity_id text,
  ADD COLUMN IF NOT EXISTS order_id text,
  ADD COLUMN IF NOT EXISTS payment_id text,
  ADD COLUMN IF NOT EXISTS subscription_id text,
  ADD COLUMN IF NOT EXISTS amount_paise bigint,
  ADD COLUMN IF NOT EXISTS status text;

COMMENT ON TABLE public.webhook_events IS
  'Provider webhook receipts (event type, ids, amount, status; no payload PII). 90-day retention.';
COMMENT ON COLUMN public.webhook_events.entity_id IS
  'Provider id of what the event is about: a payment, order, refund, dispute or subscription.';
COMMENT ON COLUMN public.webhook_events.amount_paise IS
  'Amount of that item in paise. For a subscription event it is the payment''s amount.';
