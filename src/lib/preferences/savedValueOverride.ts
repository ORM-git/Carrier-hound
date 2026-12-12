/**
 * One rule for "what did the reader say on this screen, and what did they save earlier".
 *
 * Owner, 11 Dec 15:16: saved preferences and filters are the same thing - whatever is saved shows as
 * selected and decides which jobs are shown. So a control the reader has not touched falls back to the
 * saved value (that is the request), and a control the reader HAS touched wins over it.
 *
 * The case this exists for: a saved chip the reader removes. The page deletes the parameter when a
 * control has no explicit value, and the route/pool fall back to the saved row when the parameter is
 * absent, so a removed saved value used to come straight back on the next request - a dismiss control
 * with extra steps. An explicit clear has to be able to say "nothing", which is why "all"/"any" are
 * read here as a value of their own rather than as an absent parameter.
 *
 * Every path that chooses between an explicit value and a saved one goes through this function, so the
 * route and the client pool cannot disagree about what a saved value means.
 */

/** Values a control sends when the reader cleared it: the two spellings the UI already uses. */
export const EXPLICIT_CLEAR_VALUES = ["all", "any"] as const;

/** True when the parameter is present and says "no constraint" (an explicit clear, not an absence). */
export function isExplicitClear(value?: string | null): boolean {
  const v = (value ?? "").trim().toLowerCase();
  return (EXPLICIT_CLEAR_VALUES as readonly string[]).includes(v);
}

/**
 * The value to use: the reader's explicit choice, else the saved one, else "". An explicit clear wins
 * over the saved value and means "no constraint".
 */
export function savedOrExplicit(
  explicit: string | null | undefined,
  saved: string | null | undefined
): string {
  if (isExplicitClear(explicit)) return "";
  const e = (explicit ?? "").trim();
  return e || (saved ?? "").trim();
}
