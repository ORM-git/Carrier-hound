/**
 * The saved values a reader cleared on this visit ("clear" on a filter chip).
 *
 * A cleared value must not be re-applied from the saved row: the route reads the profile itself, so without this a
 * cleared saved floor or level would come straight back and the chip would be a lie. Nothing here writes anything -
 * the saved preferences are untouched and come back on the next visit.
 */
export type ClearedSavedKey = "level" | "datePosted" | "minSalary" | "countryCode";

export function parseClearedSaved(raw: string | null | undefined): Set<string> {
  return new Set(
    String(raw ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

/** The value to use for a saved answer: null when the reader cleared it on this visit. */
export function afterCleared<T>(value: T | null | undefined, cleared: Set<string>, key: ClearedSavedKey): T | null {
  if (cleared.has(key)) return null;
  return value ?? null;
}
