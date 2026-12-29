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
  /**
   * The continuation cursor the list was holding when the reader left (21 Dec 2026).
   *
   * Without it a restored list resumes by PAGE NUMBER, and a page number is an OFFSET on the server: measured on
   * production the same read is 6.7ms at offset 0, 61ms at 100, and 23,610-27,223ms from 250 up, because the planner
   * abandons the ordering index for a bitmap scan and never switches back. The cursor is 45ms at page 40 on the same
   * read. So a reader who had scrolled and came back was paying the deepest, slowest read in the product for one
   * tap on a card.
   *
   * Absent on a snapshot written before this field existed: `null` means "no cursor", which is the old behaviour and
   * is correct for a list that had reached its end.
   */
  c?: string | null;
  /**
   * The rows on screen came from a truncated answer (a degraded serve or the server's fallback pool), so "no
   * continuation" in it is not proof of the end of the list (29 Dec 2026).
   *
   * Without it a restored list could show the end-of-list line over rows that were cut when the reader left, because
   * the flag lived only in page state and a snapshot carried the rows without it. Absent on a snapshot written before
   * this field existed: `false` is the old behaviour, and a list that truly ended is not truncated.
   */
  t?: boolean;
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
