-- ============================================================================
-- Migration: a saved city filter on user_preferences, beside the saved country
-- Description: one optional city / area, saved from the Preferences sheet's
--   Location section. The feed narrows to jobs whose location text contains it,
--   the same way the saved country narrows on country_code.
--
--   NULL means "no city saved": the feed is not narrowed by place.
--   Single value on purpose. The query is one `location ILIKE %city%` ANDed
--   with the country clause, which is the exact shape the explicit city filter
--   already runs; a list would become an OR of ILIKEs, a new query shape on the
--   route that has been 503ing.
--
-- Owner-applied. Until it is applied the app reads without the column and the
-- City control is shown as unavailable; a save that sets a city fails loudly
-- instead of silently dropping it.
-- ============================================================================

ALTER TABLE public.user_preferences
ADD COLUMN IF NOT EXISTS city TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_preferences_city_check') THEN
    ALTER TABLE public.user_preferences
      ADD CONSTRAINT user_preferences_city_check
      CHECK (
        city IS NULL
        OR (length(btrim(city)) BETWEEN 2 AND 80 AND city !~ '[%_]')
      );
  END IF;
END $$;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   ALTER TABLE public.user_preferences DROP CONSTRAINT IF EXISTS user_preferences_city_check;
--   ALTER TABLE public.user_preferences DROP COLUMN IF EXISTS city;
-- The constraint goes first so the column drop cannot fail on it.
--
-- NOTE: this column is already in use - applied in production 14:29 IST, 12 Dec, and readers may have
-- saved cities in it. Dropping it discards those values; there is no second copy to restore them from.
-- If the intent is only to stop the feed narrowing by city, turn the control off in the app first and
-- leave the column alone.
-- ============================================================================
