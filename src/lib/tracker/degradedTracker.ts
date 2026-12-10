/**
 * Whether the tracker-backed tabs (Saved, Liked, Applied) must show a retry instead of an empty state.
 *
 * These tabs are built from the tracker read, not from the feed request, so the feed's own degraded block
 * (`showsDegradedFeedState`) deliberately does not cover them. The tracker needs its own distinction: a read that
 * timed out or failed is not an empty tracker, and on a device with no local cache the two are indistinguishable
 * on screen. A degraded read that still has rows to show shows those rows.
 */
export function showsTrackerDegradedState(tab: string, trackerDegraded: boolean, rowsOnTab: number): boolean {
  if (!trackerDegraded) return false;
  if (tab !== "saved" && tab !== "liked" && tab !== "applied") return false;
  return rowsOnTab === 0;
}

/**
 * The number a tracker tab may claim. A degraded read cannot say how many applications the user has, so it claims
 * no number at all rather than a count of whatever was in the local cache.
 */
export function trackerTabCount(trackerDegraded: boolean, count: number): number | null {
  return trackerDegraded ? null : count;
}
