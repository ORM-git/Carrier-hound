-- PROPOSED, NOT APPLIED. Owner-run after QA2 GO on the preference-exclusions patch.
-- Owner 9 Dec exclusions (clearance / citizen-only / IC-vs-manager / staffing agencies): one jsonb column on
-- user_preferences. No backfill, no defaults, no RLS/grant changes; NULL = never saved. Idempotent.
-- PRE-CHECK: SELECT attname FROM pg_attribute WHERE attrelid='public.user_preferences'::regclass AND attname='preference_exclusions';  -- expect 0 rows
BEGIN;
SET LOCAL lock_timeout = '3s';  -- QA2 r397: fail fast instead of queueing behind a long lock
ALTER TABLE public.user_preferences ADD COLUMN IF NOT EXISTS preference_exclusions jsonb;
COMMENT ON COLUMN public.user_preferences.preference_exclusions IS 'Owner 9 Dec exclusions: {excludeClearance, excludeCitizenOnly, roleTrack ic|manager|null, excludeStaffingAgencies}. Read server-side only when PREFERENCE_EXCLUSIONS_ENABLED=true.';
COMMIT;
-- POST-CHECK: SELECT attname, atttypid::regtype FROM pg_attribute WHERE attrelid='public.user_preferences'::regclass AND attname='preference_exclusions';  -- expect 1 row, jsonb
-- Rollback: ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS preference_exclusions; (only after the API code stops reading it)
