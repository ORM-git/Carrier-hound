-- 20261220a: the open-offer-order unique index carries the reader.
--
-- Live, 20 Dec 2026 (QA walk): the index is
--
--   CREATE UNIQUE INDEX payment_orders_one_open_order_per_offer_plan ON public.payment_orders
--     USING btree (offer_id, plan_code)
--     WHERE ((offer_id IS NOT NULL) AND (status = ANY (ARRAY['created'::text, 'paid'::text])));
--
-- and `findOpenOfferOrder` filtered the same two columns. So one reader's order answered for every other reader on the
-- same offer and plan, and their Buy click was refused with 409 OFFER_ORDER_PENDING for an order they never placed.
--
-- The predicate is not just 'created': a PAID row sits in this index too, so a reader who already bought an offer locks
-- every other reader out of that offer and plan until their row leaves the index. That is not a stale-order edge case.
--
-- The only change is the column list: (offer_id, plan_code) -> (user_id, offer_id, plan_code). The predicate, the
-- uniqueness and the name stay exactly as they are, so the guarantee keeps its meaning and only gains the reader.
-- Cost: the index covers 1 row of 17, is 16 kB, and the table is 168 kB. Plain DROP + CREATE is instant; no CONCURRENTLY.
--
-- Run in the Supabase SQL editor (it runs a transaction, so CONCURRENTLY would fail there anyway). Forward-only, with a
-- drop-if-exists on the old name so it is safe on a database where the index has already been touched.

begin;

drop index if exists public.payment_orders_one_open_order_per_offer_plan;

create unique index payment_orders_one_open_order_per_offer_plan
  on public.payment_orders using btree (user_id, offer_id, plan_code)
  where ((offer_id is not null) and (status = any (array['created'::text, 'paid'::text])));

comment on index public.payment_orders_one_open_order_per_offer_plan is
  'One open order per reader per offer per plan (20261220a). The reader is part of the key: without user_id one reader''s open or paid offer order refused every other reader''s purchase of the same offer and plan.';

commit;

-- After: a second reader on the same offer and plan can place their own order; the same reader still cannot hold two
-- open orders for one offer.
