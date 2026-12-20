// Row 69: a guest or Free reader who taps a card leaves /jobs; Back must return to the same place, not page 1.
// The loaded rows, the page reached and the scroll offset are kept in sessionStorage for that one history entry only
// (the entry is tagged in history.state), so a fresh visit to /jobs never restores an old list.
import type { LiveJob } from "@/lib/jobs/service";

const KEY = "cm_feed_back_v1";
// The pricing page's Back to jobs control leaves this behind on the way out. It has to exist: the snapshot is tied to
// the history entry the reader leaves, and a Link back is a push, which creates a fresh entry with no tag - so the
// entry tag alone can never restore the feed on this path (owner, 20 Dec 2026).
const RETURN_KEY = "cm_feed_return_v1";
const RETURN_TTL_MS = 5 * 60 * 1000;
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

/** The Back to jobs control says: the next arrival on the feed is this reader coming back. Consumed once. */
export function markFeedReturn(now: number = Date.now()): void {
  try {
    if (typeof window === "undefined") return;
    window.sessionStorage.setItem(RETURN_KEY, String(now));
  } catch {
    /* storage blocked: the return loads the feed as before */
  }
}

function clearFeedReturn(): void {
  try {
    window.sessionStorage.removeItem(RETURN_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** True while a marked return is fresh. An expired mark is dropped here, so it can never scroll a later visit. */
function readFeedReturn(now: number): boolean {
  try {
    if (typeof window === "undefined") return false;
    const raw = window.sessionStorage.getItem(RETURN_KEY);
    if (!raw) return false;
    const at = Number(raw);
    if (!Number.isFinite(at) || now < at || now - at > RETURN_TTL_MS) {
      clearFeedReturn();
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function readFeedSnapshot(queryKey: string, now: number = Date.now()): FeedSnapshot | null {
  try {
    if (typeof window === "undefined") return null;
    const tag = (window.history.state ?? {})[TAG];
    const returning = readFeedReturn(now);
    if (!tag && !returning) return null;
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw) as FeedSnapshot;
    // Either the entry the snapshot was tagged on came back (a history pop), or the reader pressed Back to jobs and
    // that control marked this arrival. Both are the same reader on the same question; anything else is a fresh visit.
    if (snap.id !== tag && !returning) return null;
    if (snap.queryKey !== queryKey) return null;
    if (!Array.isArray(snap.rows) || snap.rows.length === 0) return null;
    if (now - snap.savedAt > MAX_AGE_MS) return null;
    if (returning) clearFeedReturn(); // one arrival, one restore
    return snap;
  } catch {
    return null;
  }
}
