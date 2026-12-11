/**
 * The feed ladder: what a feed relaxes, and in what order, when the strict filters return less than a page.
 *
 * One definition, imported by every route that composes a feed. Two copies of a rung order drift apart, and the
 * version that drifts is the one that starts relaxing country first.
 *
 * Owner policy (11 Dec): lighten the filters instead of ending the list. Most optional first - salary and date are
 * preferences, work model and job type are conveniences, seniority narrows the field, and the category is the
 * reader's own statement so it goes late. Country is last and only ever widens to worldwide-remote: a job the reader
 * cannot legally take is never a better answer than a short page.
 */

export type FeedRung = "salary" | "date" | "work_model" | "job_type" | "seniority" | "category" | "other_countries";

/** Declared order. Relaxation k happens only after every rung before it has been tried. */
export const FEED_LADDER: readonly FeedRung[] = ["salary", "work_model", "job_type", "seniority", "category", "other_countries"];
// `date` is deliberately not a rung (owner, 11 Dec): he sets a specific number in a control, and serving rows outside
// it makes the page state something untrue about the results. A 3-day window that runs out is a true end of the feed.

/** The word the response uses for a rung. `category` is the row-71 contract's `role`. */
export const FEED_RUNG_LABEL: Record<FeedRung, string> = {
  salary: "salary",
  date: "date",
  work_model: "work_model",
  job_type: "job_type",
  seniority: "seniority",
  category: "category",
  other_countries: "other_countries",
};

/**
 * The ladder is ON by default and TIER_CONTINUATION_ENABLED exists only to switch it off in an emergency (owner,
 * 11 Dec: "turn the flag on first, for unlimited jobs"). Absent, empty, or any value not in the off set means on, so
 * the deployed behaviour never depends on an environment variable nobody can read. These exact values disable it.
 */
export const TIER_CONTINUATION_OFF = ["false", "0", "off", "no", "disabled"] as const;

export const tierContinuationEnabled = (value: string | null | undefined): boolean =>
  !TIER_CONTINUATION_OFF.includes(String(value ?? "").trim().toLowerCase() as (typeof TIER_CONTINUATION_OFF)[number]);

/** The rungs a request could relax, in declared order, given which filters it actually carries. */
export function declaredRungs(active: Partial<Record<FeedRung, boolean>>): FeedRung[] {
  return FEED_LADDER.filter((rung) => active[rung] === true);
}

/** How long the whole ladder may spend on one request, in milliseconds. A short page is better than a slow one. */
export const FEED_LADDER_BUDGET_MS = 1500;
