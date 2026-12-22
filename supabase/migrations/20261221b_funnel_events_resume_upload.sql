-- ==============================================================================
-- Renamed from 20261216a_funnel_events_resume_upload.sql on 21 Dec 2026, content identical apart from the rollback
-- section and this note. Applied under that name on 2026-12-16T11:45:47Z by instinct-agent, and recorded in
-- public.schema_migrations as {filename: 20261216a_funnel_events_resume_upload.sql, checksum:
-- f2919a496a01ced4d4c810e59fce5a2be25928bc7fa20af96af1a25f4604fc66}. That checksum is this file's content before the
-- two additions above. The prefix 20261216a was already taken by 20261216a_jobs_scoring_inputs.sql, so the repo's
-- version-uniqueness check rejects a second file under it and a repo built from scratch could not reach the constraint
-- production has.
--
-- APPLIED. Written 16 Dec 2026, held for the owner's one-line approval, and run on production the same day.
--
-- Main's rule for this lane: describe a schema change and wait, never migrate production.
--
-- Why: the resume step had no result event, so a reading of the onboarding funnel could not tell a reader who was
-- blocked from one who gave up - 50 clicked "Upload resume", 21 reached "Continue to Jobs", and nothing in between
-- was recorded. The event itself is one name; funnel_events has a CHECK constraint that pins the whole set, so the
-- name cannot be stored until this widens it. The frontend allowlist (src/lib/analytics/funnel.ts) and the route
-- allowlist (src/app/api/track/route.ts) are updated in the same change, so the three stay identical, which is what
-- scripts/test-funnel-frontend.ts and scripts/test-funnel-events.ts assert.
--
-- Until this runs, the event is emitted and rejected by the constraint. That is the same position we are in today,
-- with nothing recorded, so nothing is made worse by waiting.
-- ==============================================================================

alter table public.funnel_events
  drop constraint if exists funnel_events_event_check;

alter table public.funnel_events
  add constraint funnel_events_event_check check (
    event in (
      'signup_started',
      'signup_completed',
      'onboarding_started',
      'onboarding_completed',
      'onboarding_resume_upload',
      'apply_started',
      'apply_completed'
    )
  );

-- ==============================================================================
-- ROLLBACK (run manually as one autocommit statement, only if this has to be undone):
--   alter table public.funnel_events
--     drop constraint if exists funnel_events_event_check;
--   alter table public.funnel_events
--     add constraint funnel_events_event_check check (
--       event in (
--         'signup_started',
--         'signup_completed',
--         'onboarding_started',
--         'onboarding_completed',
--         'apply_started',
--         'apply_completed'
--       )
--     );
--
-- That is the six-value list 20261106e_funnel_events.sql defines, restored exactly: the rollback removes the value
-- this migration adds and nothing else. Any row already stored with 'onboarding_resume_upload' must be deleted first
-- or the constraint will refuse to re-add.
-- ==============================================================================
