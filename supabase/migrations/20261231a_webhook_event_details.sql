-- 20261231a_webhook_event_details.sql
-- Status: NOT APPLIED - staged for the keeper. Six nullable columns; no row, index, grant or existing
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
