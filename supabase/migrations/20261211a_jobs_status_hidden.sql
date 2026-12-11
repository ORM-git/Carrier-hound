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
-- LOCK SAFETY. jobs is the hottest table in the product (405k active rows, ingest writing every cycle), so the
-- constraint goes on in the two-step pattern: ADD CONSTRAINT ... NOT VALID takes a brief ACCESS EXCLUSIVE lock
-- and skips the row scan, then VALIDATE CONSTRAINT scans under SHARE UPDATE EXCLUSIVE, which blocks neither reads
-- nor writes. A plain ADD CONSTRAINT would validate every row while holding ACCESS EXCLUSIVE, stalling the feed.
-- NOT VALID still enforces the check for every new INSERT and UPDATE - only the rows that already exist go
-- unvalidated until the VALIDATE runs - so a hide that lands between the two statements is checked immediately.
--
-- Run as two statements, in this order. The DO block is one transaction: if it fails, the old constraint stays.
--
-- PRE-CHECK (read-only, run first). One row: proceed. Two rows: stop and send both definitions, because the block
-- below refuses to guess which is authoritative. Any status value beyond active/expired: stop and widen the list
-- rather than drop a constraint that allows something the new one does not.
--
--   select c.conname as constraint_name, pg_get_constraintdef(c.oid) as definition
--   from pg_constraint c
--   join pg_class t on t.oid = c.conrelid
--   join pg_namespace n on n.oid = t.relnamespace
--   where n.nspname = 'public' and t.relname = 'jobs' and c.contype = 'c'
--     and pg_get_constraintdef(c.oid) ilike '%status%';

do $$
declare
  matched int;
  con_name text;
begin
  select count(*), min(c.conname) into matched, con_name
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname = 'jobs'
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%status%';

  if matched > 1 then
    raise exception 'public.jobs has % CHECK constraints mentioning status; refusing to guess which to replace', matched;
  end if;

  if con_name is not null then
    execute format('alter table public.jobs drop constraint %I', con_name);
  end if;

  alter table public.jobs
    add constraint jobs_status_check check (status in ('active', 'expired', 'hidden')) not valid;
end $$;

-- Second statement: validate under SHARE UPDATE EXCLUSIVE, which does not block reads or writes.
alter table public.jobs validate constraint jobs_status_check;

-- VERIFICATION (read-only).
--   a. the constraint allows hidden and is validated (expect convalidated = t):
--   select c.conname as constraint_name, pg_get_constraintdef(c.oid) as definition, c.convalidated
--   from pg_constraint c
--   join pg_class t on t.oid = c.conrelid
--   join pg_namespace n on n.oid = t.relnamespace
--   where n.nspname = 'public' and t.relname = 'jobs' and c.contype = 'c'
--     and pg_get_constraintdef(c.oid) ilike '%status%';
--   b. row count before and after the validate is identical (the scan rewrites nothing):
--   select count(*) from public.jobs;
--   c. nothing is hidden yet, and no row changed status:
--   select status, count(*) from public.jobs group by status order by 1;
--   d. a hidden row is invisible to the public view (expect 0 rows):
--   select id, status, is_active from public.jobs where status = 'hidden' and is_active = true limit 5;
--
-- ROLLBACK
--   -- only valid once no row is hidden; unhide first if one is
--   -- (POST /api/admin/jobs/unhide, or: update public.jobs set status = 'active', is_active = true where status = 'hidden';)
--   alter table public.jobs drop constraint jobs_status_check;
--   alter table public.jobs
--     add constraint jobs_status_check check (status in ('active', 'expired')) not valid;
--   alter table public.jobs validate constraint jobs_status_check;
