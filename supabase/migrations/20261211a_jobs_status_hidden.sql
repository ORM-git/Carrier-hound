-- 20261211a: allow status = 'hidden' on public.jobs.
--
-- Why: moderation needs to take a junk or scam listing out of the public feed without deleting the row and
-- without touching the ingest path. public.jobs_public reads `WHERE is_active = true OR status = 'active'`, so
-- a row with status 'hidden' and is_active false is excluded from both branches. Flipping is_active alone is
-- NOT enough: a row whose status is still 'active' stays visible through the second branch.
--
-- This is the whole change: widen the status CHECK. The view, the RLS policy and the indexes are untouched.
-- Nothing in the app writes 'hidden' except POST /api/admin/jobs/hide, which fails closed with a 503 naming
-- this file until it has been applied.
--
-- Idempotent: it finds whichever CHECK on public.jobs constrains status, drops it, and adds the same constraint
-- with the extra value. Run as one statement; the DO block is one transaction, so a failure leaves the old
-- constraint in place.

do $$
declare
  con_name text;
begin
  select c.conname into con_name
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname = 'jobs'
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%status%'
    and pg_get_constraintdef(c.oid) ilike '%expired%'
  limit 1;

  if con_name is not null then
    execute format('alter table public.jobs drop constraint %I', con_name);
  end if;

  alter table public.jobs drop constraint if exists jobs_status_check;

  alter table public.jobs
    add constraint jobs_status_check check (status in ('active', 'expired', 'hidden'));
end $$;
