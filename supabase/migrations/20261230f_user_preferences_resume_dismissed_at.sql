-- ============================================================================
-- Migration: 20261230f_user_preferences_resume_dismissed_at.sql
-- Status: NOT APPLIED - verified against public.schema_migrations on 30 Dec 14:08Z, which holds no row for this file.
-- Record it after applying:
--   node scripts/record-migration.cjs 20261230f_user_preferences_resume_dismissed_at
--
-- Rollback: the column is additive and nothing reads it without a capability probe, so the undo is dropping it.
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS resume_dismissed_at;
-- Dropping it returns the feed gate to the behaviour it had before this migration, which is the code path a deploy
-- that lands first already serves.
--
-- Safety: one nullable column with no default, no backfill and no index; one COMMENT. No existing column, row,
-- constraint or grant is changed.
-- ============================================================================

-- A reader who removes their own resume has answered the question; the gate must not read that as an incomplete account.
--
-- The resume gate reads three stores for "does a resume exist" and any one answering present serves the feed. When all
-- three are empty the middleware sends a completed account to /onboarding?step=2&requireResume=1, so a deliberate delete
-- would lock a paying reader out of the feed instead of leaving them with an unpersonalised one.
--
-- Nullable and additive: a deploy that lands before this migration serves exactly what it serves today, because the code
-- reads the column behind a capability probe and treats "no column" as "no dismissal recorded".
ALTER TABLE public.user_preferences
  ADD COLUMN IF NOT EXISTS resume_dismissed_at timestamptz;

COMMENT ON COLUMN public.user_preferences.resume_dismissed_at IS
  'When the reader deleted their own resume (30 Dec 2026). The feed gate serves the page unpersonalised instead of sending a completed account back to onboarding. Null = no dismissal recorded.';

-- No backfill, no default, no index: the column is read for one user id at a time, on a row the gate already fetches by
-- primary key.
