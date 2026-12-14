-- The post-onboarding demo's one-shot marker (owner, 15 Dec).
--
-- The demo runs once for a reader who has just finished onboarding: they see the tour over their own scored rows, they
-- are handed to pricing, and when they come back they keep the return state - the top card open, the rest masked.
--
-- The marker is written by the server when the reader finishes the demo, and it is what the feed's row-0 unmask is
-- keyed to, so a browser cannot ask for an unmasked row by adding a query parameter. It is set once and never cleared:
-- "the state is theirs to keep" (main, 15 Dec). A Pro reader never runs the demo, so never gets the marker; a reader
-- who has the marker and later upgrades and downgrades still has exactly the one open card they already used, because
-- the marker is a single timestamp and the unmask is a single row.
ALTER TABLE public.user_preferences
  ADD COLUMN IF NOT EXISTS post_onboarding_demo_at timestamptz;

COMMENT ON COLUMN public.user_preferences.post_onboarding_demo_at IS
  'When this account finished the post-onboarding demo. Set once by /api/demo/post-onboarding; the feed keys its one-open-card state to it.';
