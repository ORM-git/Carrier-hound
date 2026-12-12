/**
 * "The first job card has painted" - the one signal the analytics beacons wait for.
 *
 * Measured on the live build 12 Dec: on `/jobs` the page fired three `/api/track` calls while the
 * feed was still loading and each one held a connection for 2.4-3.0 s, competing with the requests
 * that actually put cards on screen. The beacons are worth nothing before the reader sees a job, so
 * they now go out after the first card paints - or after a fallback window, so a page that shows no
 * cards (empty results, an error) still reports its vitals.
 */

export const FIRST_FEED_CARD_EVENT = "cm:first-feed-card";

/** How long a feed page waits for a first card before it reports anyway. */
export const FEED_PAINT_FALLBACK_MS = 8000;

let painted = false;

/** Routes that render the job feed (and therefore have a first card to wait for). */
export function isFeedRoute(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return (
    pathname === "/jobs" ||
    pathname.startsWith("/jobs/") ||
    pathname === "/job-search" ||
    pathname.startsWith("/job-search/")
  );
}

/** Called once, by the feed, when its first card has been painted. Idempotent. */
export function markFirstFeedCardPainted(): void {
  if (painted || typeof window === "undefined") return;
  painted = true;
  window.dispatchEvent(new Event(FIRST_FEED_CARD_EVENT));
}

export function isFirstFeedCardPainted(): boolean {
  return painted;
}

/**
 * Runs `cb` once the first feed card has painted, or after `fallbackMs` if it never does.
 * Off a feed route, and when the card is already painted, it runs immediately.
 * Returns a cancel function; calling it prevents `cb` from running.
 */
export function whenFeedPainted(
  pathname: string | null | undefined,
  cb: () => void,
  fallbackMs: number = FEED_PAINT_FALLBACK_MS
): () => void {
  if (typeof window === "undefined" || !isFeedRoute(pathname) || painted) {
    cb();
    return () => {};
  }

  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (timer !== null) clearTimeout(timer);
    window.removeEventListener(FIRST_FEED_CARD_EVENT, fire);
  };
  const fire = () => {
    if (done) return;
    done = true;
    cleanup();
    cb();
  };

  window.addEventListener(FIRST_FEED_CARD_EVENT, fire);
  timer = setTimeout(fire, fallbackMs);

  return () => {
    done = true;
    cleanup();
  };
}

/** For tests only: forget that a card was painted. */
export function resetFeedPaintForTesting(): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("resetFeedPaintForTesting is restricted to explicit test environments");
  }
  painted = false;
}
