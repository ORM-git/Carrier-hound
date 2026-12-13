-- 848a1c7a-fae3-4e3a-8764-fa250d6f8f12: the only row in public.jobs whose posted_at is in the future.
-- A date-only Date_Opened from the Zoho Recruit adapter (normalizeDate makes it midnight UTC) landed as
-- 2026-12-30T00:00:00Z, 19 days ahead of the fetch, so newest-sort pinned it to the top of the guest feed.
-- Set it to the row's own first_seen_at, the honest "when we first saw it"; do not set it to now(), which
-- would re-date the row on every run. Idempotent: the WHERE clause stops matching once it has run.
update public.jobs
   set posted_at = first_seen_at
 where id = '848a1c7a-fae3-4e3a-8764-fa250d6f8f12'
   and posted_at > now();
