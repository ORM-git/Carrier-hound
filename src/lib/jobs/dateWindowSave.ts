import type { UserPreferences } from "@/lib/auth/types";
import { dateWindowClearedByReader, parseDatePosted, stricterDatePosted } from "@/lib/preferences/feedConstraints";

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

/**
 * The write for a date-posted choice, from whichever control the reader used (main, 28 Dec 2026).
 *
 * The clear half is above and shipped: owner, 20 Dec 2026, "the date-posted bar wins - tapping Any time clears a saved
 * window". The CHOOSE half was missing. `date_posted` is written only when the saved row carries `datePosted`
 * (`session.ts:862`), and no caller ever set it - the only writer was the clear - so a window the reader picked lived
 * in the URL and the session and died on reload, while their country and job type came back.
 *
 * Returns null when there is nothing to write: no loaded row, a value that is not a window, or the value already
 * stored. Spreads the row for the reason above `clearedDateWindowPatch`: a save carrying only `datePosted` would erase
 * roles, locations, categories, the salary floor and the rest.
 */
export function dateWindowPatch(
  preferences: UserPreferences | null | undefined,
  requested: string | null | undefined
): UserPreferences | null {
  if (!preferences) return null;
  const cleared = clearedDateWindowPatch(preferences, requested);
  if (cleared) return cleared;
  const chosen = parseDatePosted(requested);
  if (!chosen) return null;
  if (parseDatePosted(preferences.datePosted) === chosen) return null;
  return { ...preferences, datePosted: chosen };
}

/**
 * The window the request actually applies, and whether it came from the reader's saved preferences (row 205).
 *
 * The feed sends the stricter of the bar's window and the saved one (`service.ts:828`, `stricterDatePosted`), so a
 * reader whose preferences hold "Past 3 days" gets a three-day feed while the bar reads "Any time" - and the Current
 * filters panel, which was built from the bar's own value, said nothing at all. A filter the reader cannot see is a
 * filter they cannot take off.
 */
export function effectiveDateWindow(
  selected: string | null | undefined,
  saved: string | null | undefined
): { window: string; fromSaved: boolean } {
  // An explicit "Any time" is a statement about the REQUEST, not only about the control (main, 28 Dec 2026): the
  // saved window is a default for a session that has expressed nothing, so it must not outlive the reader declining it.
  // Before this, the control read "Past 3 days" after the click - the fallback filled the empty draft - and the click
  // looked inert.
  if (dateWindowClearedByReader(selected)) return { window: "", fromSaved: false };
  const effective = stricterDatePosted(selected || null, saved || null) ?? "";
  const bar = (selected ?? "").trim().toLowerCase();
  const fromSaved = Boolean(saved) && effective === saved && !(bar && bar !== "all" && bar === saved);
  return { window: effective, fromSaved };
}
