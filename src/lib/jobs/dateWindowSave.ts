import type { UserPreferences } from "@/lib/auth/types";

/** The values a date-posted control sends when the reader means "no window". */
function isCleared(requested: string | null | undefined): boolean {
  const v = (requested ?? "").trim().toLowerCase();
  return !v || v === "all" || v === "any" || v === "any time";
}

/**
 * What to save when the reader taps "Any time" on the date-posted bar, or null when there is nothing to save.
 *
 * Owner, 20 Dec 2026 (via main): "the date-posted bar wins - tapping Any time clears a saved window, so the bar and the
 * list agree." The saved window is not only a chip: it lives in the reader's saved preferences (`date_posted`, written
 * through `feedConstraintColumns`), and the feed applies it server-side from those preferences. So clearing the bar
 * alone would leave the list still filtered by the stored window while the bar says "Any time" - the same complaint
 * with a different cause. This patch clears the stored window when, and only when, the reader clears the bar.
 *
 * Choosing a window is not this function's job: a real value returns null, so the only write from here is a clear.
 *
 * The returned object SPREADS the loaded preferences because `saveUserPreferences` is a full-row upsert
 * (src/lib/auth/session.ts:888): a save carrying only `datePosted` would erase roles, locations, categories,
 * experience level, job types, work auth and the salary floor.
 */
export function clearedDateWindowPatch(
  preferences: UserPreferences | null | undefined,
  requested: string | null | undefined
): UserPreferences | null {
  if (!preferences) return null;
  if (!isCleared(requested)) return null;
  if (!preferences.datePosted) return null;
  return { ...preferences, datePosted: null };
}
