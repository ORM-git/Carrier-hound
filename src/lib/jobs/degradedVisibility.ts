/** Tabs on /jobs. Only "recommended" is backed by the feed request. */
export type JobsTab = "recommended" | "saved" | "liked" | "applied";

/**
 * Whether a feed answer is a failure the user has to be told about, rather than an empty result.
 *
 * A failed request and a real empty answer both arrive as zero rows, and only one of them may say "no jobs".
 * Rows that came back are never discarded, so a partial answer that still carried data renders the data, and a
 * failure never blanks a list that is already on screen.
 */
export function feedAnswerIsFailure(res: {
  error?: string | null;
  isDegraded?: boolean;
  jobs?: unknown[] | null;
}): boolean {
  return Boolean(res.isDegraded) || Boolean(res.error && (res.jobs?.length ?? 0) === 0);
}

/**
 * Whether the feed-degraded block ("Couldn't load jobs" + Retry) replaces the list.
 *
 * The saved, liked and applied tabs build their cards from the tracker and the resolved-jobs map, not
 * from the feed request, so a slow or degraded feed must never blank them (owner report 9 Dec: the
 * Applied tab showed "Applied 1" above "Couldn't load jobs"). The hidden-jobs view is part of the
 * recommended tab and keeps the block.
 */
export function showsDegradedFeedState(tab: JobsTab | string, isDegraded: boolean): boolean {
  return Boolean(isDegraded) && tab === "recommended";
}
