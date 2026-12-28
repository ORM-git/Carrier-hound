-- ============================================================================
-- Migration: 20261106i_push_subscriptions.sql
-- Purpose:   Web Push subscription storage (Backend sheet rank 13). Stores
--            browser push subscriptions so a future dispatcher can send
--            web-push notifications. Repo-side scaffolding only: no sender
--            ships until the owner makes the product decision (docs/
--            push-notifications.md).
-- Status:    APPLIED - exact apply date not recorded.
--            public.schema_migrations holds a row for this file, backfilled 2026-12-28 from
--            production evidence (index idx_push_subscriptions_user exists). Its applied_at is the
--            backfill time, not the apply time.
--            Its checksum, sha256 c3e6239b775bfe0ba74a3aaa6392bb1197ed15cd5c7711a89eab778dc64be28f,
--            is this file's hash at backfill time. Correcting this header changed the file's
--            sha256, so the two no longer match; the edit is comment-only and no executable line
--            changed.
--            The earlier header said the file was not applied. The evidence above says otherwise,
--            so it was either written before the apply or never updated; either way it is wrong
--            now.
-- Covers:    Backend sheet rank 13 (push notifications).
-- Notes:     RLS: users manage only their own subscriptions; the service
--            role bypasses RLS for the future dispatcher. Endpoint is unique
--            per spec (one browser subscription = one endpoint URL).
-- Rollback:  DROP TABLE IF EXISTS public.push_subscriptions;
-- ============================================================================

create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at  timestamptz
);

create index if not exists idx_push_subscriptions_user
  on public.push_subscriptions (user_id)
  where revoked_at is null;

alter table public.push_subscriptions enable row level security;

drop policy if exists "push_subscriptions_owner_select" on public.push_subscriptions;
create policy "push_subscriptions_owner_select"
  on public.push_subscriptions for select
  using (auth.uid() = user_id);

drop policy if exists "push_subscriptions_owner_insert" on public.push_subscriptions;
create policy "push_subscriptions_owner_insert"
  on public.push_subscriptions for insert
  with check (auth.uid() = user_id);

drop policy if exists "push_subscriptions_owner_update" on public.push_subscriptions;
create policy "push_subscriptions_owner_update"
  on public.push_subscriptions for update
  using (auth.uid() = user_id);

drop policy if exists "push_subscriptions_owner_delete" on public.push_subscriptions;
create policy "push_subscriptions_owner_delete"
  on public.push_subscriptions for delete
  using (auth.uid() = user_id);
