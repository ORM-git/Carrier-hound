-- ============================================================================
-- Migration: 20261202a_user_events.sql
-- Purpose:   Per-user behaviour events for the admin user record: jobs shown per page (impressions), logins, filter and
--            search choices, job clicks. Written only by POST /api/events for SIGNED-IN users after cookie consent.
-- Status:    NOT APPLIED - owner applies in the Supabase SQL editor, then runs
--            node scripts/record-migration.cjs 20261202a_user_events
-- Notes:     Additive: a new table only. Service role only (RLS on, no policies, no grants to anon/authenticated).
--            Until applied, the API insert fails silently (fail-open) and the admin page shows the section as unavailable.
--            Deleting an auth user deletes their events.
-- Rollback:  DROP TABLE IF EXISTS public.user_events;
-- ============================================================================

create table if not exists public.user_events (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  event_type  text not null check (event_type in ('feed_impression', 'login', 'job_click', 'filter_change', 'search')),
  path        text,
  session_id  text,
  properties  jsonb not null default '{}'::jsonb,
  client_ts   timestamptz,
  created_at  timestamptz not null default now()
);

create index if not exists idx_user_events_user_created on public.user_events (user_id, created_at desc);
create index if not exists idx_user_events_type_created on public.user_events (event_type, created_at desc);

alter table public.user_events enable row level security;
revoke all on public.user_events from anon, authenticated;
grant select, insert, delete on public.user_events to service_role;

-- Optional retention (keeps the table bounded; 180 days):
-- delete from public.user_events where created_at < now() - interval '180 days';
