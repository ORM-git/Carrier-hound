-- ============================================================================
-- Migration: 20261106j_inbound_replies.sql
-- Purpose:   Inbound reply storage (Backend sheet rank 14). The sender
--            mailbox (GMAIL_SENDER_EMAIL) had no inbound processing: replies
--            to product mail were invisible. This table stores polled
--            replies for review and downstream handling.
-- Status:    APPLIED - exact apply date not recorded.
--            public.schema_migrations holds a row for this file, backfilled 2026-12-28 from
--            production evidence (index idx_inbound_replies_received exists). Its applied_at is the
--            backfill time, not the apply time.
--            Its checksum, sha256 db2fb4b9c17643737da5be66d2bc91d0c0a59d570c9d3884ed79b5a6a4085676,
--            is this file's hash at backfill time. Correcting this header changed the file's
--            sha256, so the two no longer match; the edit is comment-only and no executable line
--            changed.
--            The earlier header said the file was not applied. The evidence above says otherwise,
--            so it was either written before the apply or never updated; either way it is wrong
--            now.
-- Covers:    Backend sheet rank 14 (reply-to / inbound handling).
-- Notes:     RLS enabled with no user-facing policies: only the service role
--            (poller, admin tooling) can read or write. kind is a coarse
--            hint only; bounce/unsubscribe handling proper lives in the
--            dedicated sheet rows (38/39), not here.
-- Rollback:  DROP TABLE IF EXISTS public.inbound_replies;
-- ============================================================================

create table if not exists public.inbound_replies (
  id            uuid primary key default gen_random_uuid(),
  message_id    text not null unique,      -- Gmail message id (dedupe key)
  thread_id     text,
  from_address  text not null,
  subject       text,
  body_excerpt  text,                      -- truncated by the poller
  kind          text not null default 'reply'
                check (kind in ('reply', 'bounce_suspect', 'unsubscribe_suspect')),
  received_at   timestamptz not null,
  processed_at  timestamptz
);

create index if not exists idx_inbound_replies_received
  on public.inbound_replies (received_at desc);

alter table public.inbound_replies enable row level security;
