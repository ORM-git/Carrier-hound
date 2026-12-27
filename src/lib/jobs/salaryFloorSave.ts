import { saveUserPreferences } from "@/lib/auth/session";
import type { UserPreferences } from "@/lib/auth/types";

/**
 * What to save when a reader changes the salary floor on the jobs screen, or null when there is nothing to save.
 *
 * Owner, 20 Dec 2026 (via main): "save the salary floor from the jobs screen too", because a reload forgot it and the
 * reader had to type it again. The narrow reading is the whole rule: only an explicit change on this screen saves. A
 * restore from the saved row or from a URL param is not a change, and saving one would let a shared
 * `?salaryMin=...` link overwrite the floor the reader set somewhere else - the opposite of what he asked for.
 *
 * The returned object SPREADS the loaded preferences, and that is load-bearing rather than tidy:
 * `saveUserPreferences` is a full-row upsert (src/lib/auth/session.ts:888 - `roles: prefs.roles || []`,
 * `locations: prefs.locations || []`, and every other column the same way). A save carrying only the floor would erase
 * the reader's roles, locations, categories, experience level, job types and work auth. Returning a patch built from
 * the loaded row makes that impossible to get wrong at the call site.
 */
export function salaryFloorSavePatch(
  preferences: UserPreferences | null | undefined,
  rawMin: string,
  currency: string | null | undefined
): UserPreferences | null {
  if (!preferences) return null;
  const typed = (rawMin ?? "").trim();
  const nextMin = typed ? Number(typed) : undefined;
  // A half-typed number is not a floor: saving it would store a value the reader never chose.
  if (typed && !Number.isFinite(nextMin as number)) return null;
  if ((preferences.minSalary ?? undefined) === (nextMin ?? undefined)) return null;
  return {
    ...preferences,
    minSalary: nextMin,
    salaryCurrency: currency || preferences.salaryCurrency,
  };
}

/** One pending write per page: the floor control can fire per keystroke, and only the last value is worth storing. */
let pending: ReturnType<typeof setTimeout> | null = null;

/**
 * Debounce, then save the floor. Lives here rather than in the page so the page carries only the call: this whole path
 * is behind a dynamic import because a save that runs on an interaction must not sit in the first-load route chunk
 * (CI, 20 Dec: the route chunk was 593 bytes over with this module in it).
 */
export function saveSalaryFloorLater(input: {
  preferences: UserPreferences | null | undefined;
  rawMin: string;
  currency: string | null | undefined;
  userId: string;
  onSaved: (next: UserPreferences) => void;
}): void {
  if (pending) clearTimeout(pending);
  pending = setTimeout(() => {
    const next = salaryFloorSavePatch(input.preferences, input.rawMin, input.currency);
    if (!next) return;
    saveUserPreferences(next, input.userId)
      .then(() => input.onSaved(next))
      .catch(() => {});
  }, 600);
}
