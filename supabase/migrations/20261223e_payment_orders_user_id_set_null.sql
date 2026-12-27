-- payment_orders.user_id: the tree describes the delete behaviour production actually runs (23 Dec 2026)
--
-- Why this file exists: three sources disagree about one column on a money table.
--
--   live catalog, 23 Dec 2026 05:48Z:   user_id uuid NULL, FK payment_orders_user_id_fkey ON DELETE SET NULL
--                                       (pg_constraint.confdeltype = 'n')
--   migration 20261103_plans_addons_usage.sql:52:   user_id uuid NOT NULL, FK ON DELETE CASCADE
--   supabase/schema.generated.sql:      inherits the migration, so NOT NULL and CASCADE
--
-- The dump is generated from the migrations - its own header says "Generated from Migrations" and
-- scripts/generate-schema-dump.ts concatenates supabase/migrations/*.sql - so it will always agree with the
-- migrations and can never show a database that disagrees with them. Nothing in this repository compares a
-- migration's text to the catalog (scripts/check-schema-dump-freshness.ts checks the dump against the migrations
-- only), so this drift passed every check we run.
--
-- This migration makes the tree describe production, so that a database rebuilt from these migrations is the
-- database we run. Both statements below are already true in production, so applying this there changes nothing:
-- DROP NOT NULL on a nullable column is a no-op, and the constraint is only replaced when the catalog does not
-- already report the SET NULL action.
--
-- No data change, no backfill, and nothing else in this table - one column's nullability and one constraint's
-- delete action, no other column, index or constraint.
--
-- What the drift was hiding, for the record (row 257): the row claimed a reader who paid and then deleted their
-- account took the payment record with them. With SET NULL the record survives - amount, provider order and payment
-- ids, status and paid_at - and what is lost is the attribution. 20 payment_orders rows exist, 6 of them paid, none
-- orphaned, and the column being nullable is why account deletion completes end to end.
--
-- ROLLBACK (manual, and only if something needs the old shape back):
--   alter table public.payment_orders drop constraint if exists payment_orders_user_id_fkey;
--   alter table public.payment_orders add constraint payment_orders_user_id_fkey
--     foreign key (user_id) references auth.users(id) on delete cascade;
--   alter table public.payment_orders alter column user_id set not null;
-- The last statement fails while any row has a null user_id, which is the whole point of the change; it is listed
-- for completeness, not as a step to run.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 1. The column is nullable in production. A no-op where it already is.
alter table public.payment_orders alter column user_id drop not null;

-- 2. The FK's delete action is SET NULL in production. Replaced only when the catalog does not already say so, so
--    applying this to production touches nothing - not even a re-validation of the constraint.
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.payment_orders'::regclass
      and conname = 'payment_orders_user_id_fkey'
      and confdeltype = 'n'
  ) then
    alter table public.payment_orders drop constraint if exists payment_orders_user_id_fkey;
    alter table public.payment_orders
      add constraint payment_orders_user_id_fkey
      foreign key (user_id) references auth.users(id) on delete set null;
  end if;
end;
$$;

commit;

-- Verify (expect attnotnull = false, and confdeltype = 'n'):
--   select attname, attnotnull from pg_attribute
--   where attrelid = 'public.payment_orders'::regclass and attname = 'user_id';
--   select conname, confdeltype, pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_user_id_fkey';
