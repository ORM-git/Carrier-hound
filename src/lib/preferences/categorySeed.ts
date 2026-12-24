/* The reader's saved job function, and whether the feed may adopt it.
 *
 * Owner, 19 Dec 2026: he chose Sales in onboarding and the feed of a signed-in Free account showed Engineering. The
 * saved categories were written correctly (onboarding derives them from the roles picked) and nothing read them: the
 * feed's category filter is URL-only. The route resolves `category` from the query string, and the page seeds
 * `selectedCategory` from the URL, a preset, a chip or the demo - never from the saved row - so a plain /jobs arrival
 * carried no category at all and the ranker surfaced whatever dominated the corpus.
 *
 * The reader's own request wins, and the only trustworthy record of it is the request as it arrived: the page's
 * URL-sync effect rewrites the URL soon after mount, so a guard read at seed time sees an empty request and seeds over a
 * function the reader had asked for. Reading the search once, at first render, is what makes the guard real - the same
 * shape as the saved salary floor (salaryFloorSeed.ts), seeded that way for the same reason.
 *
 * A saved value the picker does not know is not seeded: the route would reject it as an invalid category, and the
 * reader would meet a filter error on arrival for a preference they never asked to see here.
 */
import { JOB_FUNCTION_VALUES } from "@/lib/jobs/jobFunctions";

/** The category the request named, from the same aliases the page restores from. */
export function categoryFromRequest(search: string): string {
  const params = new URLSearchParams(search);
  return (params.get("category") || params.get("categories") || params.get("cat") || "").trim();
}

/** What the Job Function control is seeded with: the first saved category, only when the request named none. */
export function savedCategorySeed(requestSearch: string, savedCategories: unknown): string {
  if (categoryFromRequest(requestSearch)) return "";
  const list = Array.isArray(savedCategories) ? savedCategories : [];
  for (const value of list) {
    if (typeof value !== "string") continue;
    const candidate = value.trim();
    if (candidate && JOB_FUNCTION_VALUES.includes(candidate)) return candidate;
  }
  return "";
}
