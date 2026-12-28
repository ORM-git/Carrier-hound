-- ============================================================================
-- Migration: 20261121a_error_events.sql
-- Purpose:   In-product view of server request errors for the owner
--            (/admin/errors). reportRequestErrorToSentry also writes one row
--            per error here, best-effort; the admin route groups the last
--            7 days by (route, stack_hash) and sums count.
-- Status:    APPLIED - exact apply date not recorded.
--            public.schema_migrations holds a row for this file, backfilled 2026-12-28 from
--            production evidence (index idx_error_events_occurred_at exists). Its applied_at is the
--            backfill time, not the apply time.
--            Its checksum, sha256 0f8c0baae055d39e1e6d20153cac6fc973038a8a40e23365b4f6d502a2bc4426,
--            is this file's hash at backfill time. Correcting this header changed the file's
--            sha256, so the two no longer match; the edit is comment-only and no executable line
--            changed.
--            The earlier header said the file was not applied. The evidence above says otherwise,
--            so it was either written before the apply or never updated; either way it is wrong
--            now.
-- Notes:     Until applied, the reporter's insert fails silently (fail-open)
--            and /api/admin/errors returns 500 with the PostgREST error.
--            error_message is truncated to 500 chars by the writer; route is
--            the URL pathname only (no query string). Service role only.
-- Rollback:  DROP TABLE IF EXISTS public.error_events;
-- ============================================================================

create table if not exists public.error_events (
  id             bigint generated always as identity primary key,
  occurred_at    timestamptz not null default now(),
  route          text not null,
  error_message  text not null,
  stack_hash     text not null,
  user_id        uuid null references auth.users (id) on delete set null,
  count          integer not null default 1 check (count > 0)
);

create index if not exists idx_error_events_occurred_at
  on public.error_events (occurred_at desc);

alter table public.error_events enable row level security;

revoke all on table public.error_events from anon, authenticated;
grant all on table public.error_events to service_role;
