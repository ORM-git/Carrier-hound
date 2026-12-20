// The pricing page's Back to jobs control marks the next arrival on the feed as a return, so the feed can put the
// reader back on the row they tapped. It lives in its own module because that control is a client component on another
// route: importing the snapshot module for this small write pulled the whole snapshot reader into the pricing route's
// chunk and took the bundle budget over by 90 bytes (20 Dec).
const RETURN_KEY = "cm_feed_return_v1";
const RETURN_TTL_MS = 5 * 60 * 1000;

/** The Back to jobs control says: the next arrival on the feed is this reader coming back. Consumed once. */
export function markFeedReturn(now: number = Date.now()): void {
  try {
    if (typeof window === "undefined") return;
    window.sessionStorage.setItem(RETURN_KEY, String(now));
  } catch {
    /* storage blocked: the return loads the feed as before */
  }
}

export function clearFeedReturn(): void {
  try {
    window.sessionStorage.removeItem(RETURN_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** True while a marked return is fresh. An expired mark is dropped here, so it can never scroll a later visit. */
export function readFeedReturn(now: number): boolean {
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
