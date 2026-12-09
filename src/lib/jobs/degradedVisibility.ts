/** Tabs on /jobs. Only "recommended" is backed by the feed request. */
export type JobsTab = "recommended" | "saved" | "liked" | "applied";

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
