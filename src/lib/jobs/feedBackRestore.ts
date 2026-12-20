// Row 69: a guest or Free reader who taps a card leaves /jobs; Back must return to the same place, not page 1.
// The loaded rows, the page reached and the scroll offset are kept in sessionStorage for that one history entry only
// (the entry is tagged in history.state), so a fresh visit to /jobs never restores an old list.
import type { LiveJob } from "@/lib/jobs/service";

const KEY = "cm_feed_back_v1";
const TAG = "cmFeedSnap";
const MAX_AGE_MS = 30 * 60 * 1000;
const MAX_ROWS = 600;

export interface FeedSnapshot {
  id: string;
  queryKey: string;
  savedAt: number;
  rows: LiveJob[];
  loadedPage: number;
  hasNextPage: boolean;
  totalCount: number;
  totalCountScope: "matched" | "unfiltered_estimate";
  scrollY: number;
}

export function saveFeedSnapshot(input: Omit<FeedSnapshot, "id" | "savedAt">, now: number = Date.now()): boolean {
  try {
    if (typeof window === "undefined" || input.rows.length === 0) return false;
    const id = String(now);
    const snap: FeedSnapshot = { ...input, rows: input.rows.slice(0, MAX_ROWS), id, savedAt: now };
    window.sessionStorage.setItem(KEY, JSON.stringify(snap));
    window.history.replaceState({ ...(window.history.state ?? {}), [TAG]: id }, "");
    return true;
  } catch {
    return false; // storage full or blocked: Back just reloads the feed as before
  }
}

export function readFeedSnapshot(
  queryKey: string,
  opts: { allowUntagged?: boolean } = {},
  now: number = Date.now()
): FeedSnapshot | null {
  try {
    if (typeof window === "undefined") return null;
    // Two ways in, both meaning "this reader is coming back to this list": the entry the snapshot was tagged on came
    // back (a history pop), or the arrival carries the return marker the Back to jobs control puts in its link. A
    // marker in the link rather than in storage because a Link is a push, which replaces the tagged entry - and it
    // costs the pricing route nothing to add, where a shared storage helper pulled this whole reader into its chunk.
    const tag = (window.history.state ?? {})[TAG];
    if (!tag && !opts.allowUntagged) return null;
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw) as FeedSnapshot;
    if (snap.id !== tag && !opts.allowUntagged) return null;
    if (snap.queryKey !== queryKey) return null;
    if (!Array.isArray(snap.rows) || snap.rows.length === 0) return null;
    if (now - snap.savedAt > MAX_AGE_MS) return null;
    return snap;
  } catch {
    return null;
  }
}
