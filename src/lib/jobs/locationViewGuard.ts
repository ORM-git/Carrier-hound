/**
 * A location filter cannot run against `jobs_public`, and must say so instead of returning nothing.
 *
 * The route picks its table at `hasServiceKey ? "jobs" : "jobs_public"`. `jobs_public` is a view whose `location`
 * column is a CASE over the viewer's plan - `WHEN viewer.is_paid THEN jobs.location ... END AS location` - so for an
 * unpaid viewer it is empty on every row. Measured on 21 Dec: `location` is filled on **0 of 754,399 rows** of the
 * view, while `city` is filled on 568,511.
 *
 * A location filter applied there matches nothing, and the reader gets an empty page that reads as "no jobs in San
 * Francisco" rather than as a refusal. That is the same class of lie as a masked card that looks like a real one, and
 * it is worse than an error because nothing on screen says anything went wrong.
 *
 * So the filter refuses. It only fires when the service key is absent - production carries it, so this is the
 * misconfigured shape, not a reader's normal path - and an honest 503 in that state beats a silent empty list.
 */
export const LOCATION_VIEW_REFUSAL = "location-filter-unavailable";

/** True when a real location filter was asked for and the read would go to the view. */
export function locationFilterNeedsTheTable(targetTable: string, location: string | null | undefined): boolean {
  if (targetTable !== "jobs_public") return false;
  const term = (location || "").trim();
  return term.length > 0 && term.toLowerCase() !== "all";
}
