-- SYNTHETIC test fixture for the offline DB harness (scripts/db-harness.ts).
-- Two Pro users (admin and the "+test" user) with an active manual subscription; the "+free" user has none, as
-- test-admin-suite.ts and verify-top10-score-consistency.js expect.
insert into public.subscriptions (
  id, user_id, provider, status, current_period_start, current_period_end, created_at, updated_at
)
select
  md5('harness-sub-' || h)::uuid,
  md5('harness-user-' || h)::uuid,
  'manual',
  'active',
  timestamptz '2026-11-01 00:00:00+00',
  timestamptz '2099-01-01 00:00:00+00',
  timestamptz '2026-11-01 00:00:00+00',
  timestamptz '2026-11-01 00:00:00+00'
from unnest(array['admin', 'pro']) as h
order by h;
