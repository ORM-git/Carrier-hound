-- ==============================================================================
-- NOT APPLIED. Written 16 Dec 2026, held for the owner's one-line approval.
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
