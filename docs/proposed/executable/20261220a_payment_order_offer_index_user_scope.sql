-- 20261220a: the open-offer-order unique index carries the reader.
--
-- Live, 20 Dec 2026 (QA walk): `payment_orders_one_open_order_per_offer_plan` is keyed on (offer_id, plan_code) with no
-- user_id, and `findOpenOfferOrder` was not user-scoped either. One reader's open offer order could therefore answer
-- for a different reader on the same offer and plan, and that reader's Buy click was refused with 409
-- OFFER_ORDER_PENDING for an order they never placed. That is the opposite of the owner's 20 Dec call: do not block a
-- reader who wants to pay.
--
-- Run in the Supabase SQL editor. Read the current definition first and keep it beside this file - the predicate below
-- is the one this change wants (open = created or paid), not a copy of whatever is live today:
--
--   select indexdef from pg_indexes
--    where tablename = 'payment_orders'
--      and indexname = 'payment_orders_one_open_order_per_offer_plan';
--
-- The editor runs a transaction, so no CONCURRENTLY. The table holds ~11 open rows; the build is instant.

begin;

drop index if exists public.payment_orders_one_open_order_per_offer_plan;

create unique index payment_orders_one_open_order_per_offer_plan
  on public.payment_orders (user_id, offer_id, plan_code)
  where status in ('created', 'paid');

comment on index public.payment_orders_one_open_order_per_offer_plan is
  'One open order per reader per offer per plan (20261220a). The reader is part of the key: without user_id one reader''s open offer order refused every other reader''s purchase of the same offer and plan.';

commit;

-- After: a second reader on the same offer and plan can place their own order, and the same reader still cannot hold
-- two open orders for one offer.
