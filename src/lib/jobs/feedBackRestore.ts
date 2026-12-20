// Row 69: a guest or Free reader who taps a card leaves /jobs; Back must return to the same place, not page 1.
// The loaded rows, the page reached and the scroll offset are kept in sessionStorage for that one history entry only
// (the entry is tagged in history.state), so a fresh visit to /jobs never restores an old list.
import type { LiveJob } from "@/lib/jobs/service";

const KEY = "cm_feed_back_v1";
const TAG = "cmFeedSnap";
const MAX_AGE_MS = 30 * 60 * 1000;

export interface FeedSnapshot {
  // Short keys: this object is written to sessionStorage on every departure, so its field names are paid for twice.
  id: string;
  q: string;
  a: number;
  r: LiveJob[];
  p: number;
  n: boolean;
  s: number;
}

export function saveFeedSnapshot(input: Omit<FeedSnapshot, "id" | "a">, now: number = Date.now()): boolean {
  try {
    if (typeof window === "undefined" || input.r.length === 0) return false;
    const id = String(now);
    const snap: FeedSnapshot = { ...input, id, a: now };
    sessionStorage.setItem(KEY, JSON.stringify(snap));
    history.replaceState({ ...(history.state ?? {}), [TAG]: id }, "");
    return true;
  } catch {
    return false; // storage full or blocked: Back just reloads the feed as before
  }
}

export function readFeedSnapshot(queryKey: string, returning = false, now: number = Date.now()): FeedSnapshot | null {
  try {
    // Two ways in, both meaning "this reader is coming back to this list": the entry the snapshot was tagged on came
    // back (a history pop), or the arrival carries the marker the Back to jobs control puts in its link. The marker is
    // in the link because a Link is a push, which replaces the tagged entry - and because it costs the pricing route
    // nothing to add, where a shared storage helper pulled this whole reader into its chunk.
    const tag = (history.state ?? {})[TAG];
    if (!returning && tag === undefined) return null;
    const snap = JSON.parse(sessionStorage.getItem(KEY) || "null") as FeedSnapshot | null;
    if (!snap || (!returning && snap.id !== tag)) return null;
    if (snap.q !== queryKey || !snap.r?.length || now - snap.a > MAX_AGE_MS) return null;
    return snap;
  } catch {
    return null;
  }
}
