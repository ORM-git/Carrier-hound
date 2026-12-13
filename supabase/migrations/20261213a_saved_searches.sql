-- ============================================================================
-- Migration: saved searches (owner ask, 13 Dec 2026: "build everything that is not done")
--
-- One row per signed-in reader per named filter set. The whole filter set is one jsonb document rather
-- than a column per filter:
--   { "version": 1,
--     "search": "product manager",
--     "salaryCurrency": "INR",
--     "filters": { "countryCode": "IN", "location": "Bengaluru", "category": "product", ... } }
-- built and read by src/lib/jobs/savedSearch.ts. A filter added later needs no ALTER TABLE, and a record
-- written by a different build keeps the keys this build does not read instead of losing them.
--
-- Ownership is enforced by row level security: every policy requires auth.uid() = user_id. anon loses all
-- table privileges outright, so a signed-out visitor cannot read or write here at all.
--
-- No notification, no digest, no email: saving a search stores a filter set and re-applies it on demand.
-- "Tell me when new jobs match" is deliberately not part of this table.
--
-- ROLLBACK (manual, in the Supabase SQL editor):
--   DROP POLICY IF EXISTS "saved_searches_owner_select" ON public.saved_searches;
--   DROP POLICY IF EXISTS "saved_searches_owner_insert" ON public.saved_searches;
--   DROP POLICY IF EXISTS "saved_searches_owner_update" ON public.saved_searches;
--   DROP POLICY IF EXISTS "saved_searches_owner_delete" ON public.saved_searches;
--   ALTER TABLE public.saved_searches DISABLE ROW LEVEL SECURITY;
--   DROP TABLE IF EXISTS public.saved_searches CASCADE;
-- ============================================================================

create table if not exists public.saved_searches (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 60),
  filters    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One name per reader: "Remote India" twice in the same list is never what the reader meant. Case and
-- surrounding spaces are ignored so "remote india" cannot shadow "Remote India".
create unique index if not exists saved_searches_user_name_key
  on public.saved_searches (user_id, lower(btrim(name)));

create index if not exists saved_searches_user_created_idx
  on public.saved_searches (user_id, created_at asc);

alter table public.saved_searches enable row level security;

drop policy if exists "saved_searches_owner_select" on public.saved_searches;
create policy "saved_searches_owner_select"
  on public.saved_searches for select
  using (auth.uid() = user_id);

drop policy if exists "saved_searches_owner_insert" on public.saved_searches;
create policy "saved_searches_owner_insert"
  on public.saved_searches for insert
  with check (auth.uid() = user_id);

drop policy if exists "saved_searches_owner_update" on public.saved_searches;
create policy "saved_searches_owner_update"
  on public.saved_searches for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "saved_searches_owner_delete" on public.saved_searches;
create policy "saved_searches_owner_delete"
  on public.saved_searches for delete
  using (auth.uid() = user_id);

-- Signed-in readers only: anon has no business here, and the policies above would refuse it anyway.
revoke all on public.saved_searches from anon;
grant select, insert, update, delete on public.saved_searches to authenticated;
