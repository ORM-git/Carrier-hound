/**
 * Next-page loading for the jobs feed (CM mobile item 21), kept out of the page so it can be tested directly.
 */

/** Appends a page in server order, skipping ids already shown and repeats inside the incoming page itself. */
export function appendPage<T extends { id: string }>(prev: readonly T[], incoming: readonly T[]): T[] {
  const seen = new Set(prev.map((j) => j.id));
  const out = [...prev];
  for (const job of incoming) {
    if (seen.has(job.id)) continue;
    seen.add(job.id);
    out.push(job);
  }
  return out;
}

export type PageLoadOutcome = "applied" | "busy" | "stale" | "error";

/**
 * One request at a time. reset() (list query changed) aborts the in-flight request and makes any late
 * response stale, so it is never applied.
 */
/**
 * How long a continuation may stay in flight before the loader gives up on it (owner, 15 Dec, via main).
 *
 * `busy` is the page's only guard against a second chain, and it was cleared solely by the request settling. A request
 * that never settles - a stalled connection, a hung edge read - therefore left the feed frozen for good: every later
 * gesture saw a busy loader, parked a pending refill and returned, so the reader sat at the bottom of the list with the
 * sentinel on screen and no request ever made again. Measured live on a signed-in walk that stopped at 205 cards with
 * zero further requests over several minutes. The route's own budget is about eight seconds, so this only fires on a
 * request that is not coming back.
 */
const CONTINUATION_STALL_MS = 20_000;

export function createNextPageLoader<R>(options: { stallMs?: number } = {}) {
  const stallMs = options.stallMs ?? CONTINUATION_STALL_MS;
  let inFlight: AbortController | null = null;
  let generation = 0;
  return {
    get busy() {
      return inFlight !== null;
    },
    reset() {
      inFlight?.abort();
      inFlight = null;
      generation++;
    },
    async load(
      run: (signal: AbortSignal) => Promise<R>,
      apply: (result: R) => void,
      /** Called with the thrown reason when a page really fails, so a failed continuation can be recorded
       *  rather than only shown as a Retry in place of Load More. Aborted and superseded requests are not
       *  failures and are not reported. */
      onError?: (error: unknown) => void
    ): Promise<PageLoadOutcome> {
      if (inFlight) return "busy";
      const controller = new AbortController();
      const gen = generation;
      inFlight = controller;
      // A request that never settles is a failure the reader can retry, not a stale answer to swallow: aborting it here
      // and reporting it as an error is what turns a frozen feed into a Retry control.
      let stalled = false;
      // Raced, not just aborted: a request that never settles is not a promise the signal can cancel, so the timer has to
      // be able to end the wait on its own.
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      const stall = new Promise<never>((_, reject) => {
        stallTimer = setTimeout(() => { stalled = true; controller.abort(); reject(new Error("continuation stalled")); }, stallMs);
      });
      try {
        const result = await Promise.race([run(controller.signal), stall]);
        if (stalled) {
          onError?.(new Error("continuation stalled"));
          return "error";
        }
        if (controller.signal.aborted || gen !== generation) return "stale";
        apply(result);
        return "applied";
      } catch (error) {
        if (stalled) {
          onError?.(error);
          return "error";
        }
        if (controller.signal.aborted || gen !== generation) return "stale";
        onError?.(error);
        return "error";
      } finally {
        if (stallTimer !== undefined) clearTimeout(stallTimer);
        if (inFlight === controller) inFlight = null;
      }
    },
  };
}

/** Jobs per feed request. */
export const FEED_PAGE_SIZE = 25;

/** Pages warmed behind page 1, and fetched per refill once the reader moves down the feed. */
export const PREFETCH_PAGES = 3;

/**
 * Bounded look-ahead. Called when the reader reaches rendered page `reached`; returns the last page to
 * fetch, or null while PREFETCH_PAGES or more pages are already loaded past it. At most
 * 2 * PREFETCH_PAGES - 1 pages are ever ahead of the reader, and nothing is fetched without a crossing.
 */
export function refillTarget(loaded: number, reached: number): number | null {
  return loaded - reached < PREFETCH_PAGES ? loaded + PREFETCH_PAGES : null;
}

/**
 * The target the loader aims for, including the escape from the lookahead deadlock (owner, 13 Dec: "scroll niche jaa
 * hi nhi rha"). `reached` counts RENDERED cards and `loaded` counts fetched pages, so on a degraded answer - where most
 * fetched rows never survive the filter - the loader runs PREFETCH_PAGES ahead of what rendered and `refillTarget`
 * returns null, which used to stop both automatic paths for good.
 *
 * Two escapes, and the difference between them is who is asking (owner, 16 Dec, via main):
 *
 * - A READER'S GESTURE always spends one page while the server says there is more, at most `ceiling` per gesture. It
 *   used to be gated on `cardlessPages >= 2` as well, and that gate is what refused the reader it was written for: on a
 *   feed that renders about HALF of what it fetches - measured, 205 ids fetched against 106 cards rendered on a Mumbai
 *   filter - every page renders a handful of cards, the counter resets on every decision, and the escape could never
 *   fire for the sentinel or for the reader's own scroll. The counter is the wrong signal for a gesture: the reader
 *   asking is the signal.
 * - The AUTOMATIC path keeps the yield rule it has always had: it may only escape after two consecutive decisions that
 *   rendered nothing, and never otherwise. A filter that is merely selective keeps pulling; one that has run dry ends.
 */
export function nextRefillTarget(args: {
  loaded: number;
  reached: number;
  hasNextPage: boolean;
  gesturePages: number;
  cardlessPages: number;
  ceiling: number;
  /**
   * True only when the reader has made a REAL gesture that has not been spent yet - a wheel, an End/PageDown/
   * ArrowDown/Space key, a touchmove. Scroll is deliberately not one: it fires for programmatic and scrollbar movement,
   * so a stationary reader could take the escape without asking for anything. Each gesture buys exactly one page.
   */
  gestureEscapeAllowed: boolean;
}): number | null {
  if (!args.hasNextPage) return null;
  const normal = refillTarget(args.loaded, args.reached);
  if (normal !== null) return normal;
  if (args.gesturePages >= args.ceiling) return null;
  // The reader asked: one page, whatever the pages have been rendering.
  if (args.gestureEscapeAllowed) return args.loaded + 1;
  // Nobody asked: two decisions in a row with no new card rendered - one empty decision is a slow page, two is a feed
  // that is swallowing rows - and never past the ceiling.
  if (args.cardlessPages < 2) return null;
  return args.loaded + 1;
}

/**
 * Whether a decision may take the gesture escape (row 48, 25 Dec 2026).
 *
 * The escape exists so a reader who asks for more gets one page even when the pages have been rendering nothing, and it
 * was deliberately limited to a real gesture - wheel, key, touchmove - because scroll fires for programmatic moves too,
 * and a stationary reader must not be able to pull the feed (16 Dec).
 *
 * What that missed is the desktop reader who drags the scrollbar to the bottom: the sentinel is on screen, they can see
 * there is nothing below it, and the page refuses to load because a drag is not a wheel. `scroll` fires for a drag and no
 * `wheel` does, and the distinction between the two is one the reader cannot see and should not have to.
 *
 * The reproduction behind this row (25 Dec: nine bottom-scrolls, list grew to 491 and then added nothing while "Load More
 * Positions" sat on screen and one click took it to 554) turned out to be a CDP `scroll --to bottom`: measured with wheel
 * listeners on both window and document, one call produced 0 wheel events and 31 scroll events. So that run says nothing
 * about a wheel or trackpad reader, who fires the gesture escape and is assumed working by design rather than tested. The
 * widening is justified by the gate's own rule - a reader who moved the page themselves to a sentinel they can see is
 * asking for the next page - not by that run.
 *
 * So the escape also opens when the sentinel is visible AND the reader has moved the page themselves - `readerScrolled`
 * is the page's existing "the reader moved this, not us" signal (it covers wheel, touch, keys, scrollbar drag and jump),
 * so a stationary reader, or our own anchor correction, still cannot take it. That is the whole widening: no new
 * mechanism, no change to the look-ahead bound.
 */
export function refillEscapeAllowed(args: {
  /** A real gesture produced this decision (wheel, key, touchmove). */
  gesture: boolean;
  /** The tail sentinel is on screen, so the reader is at the end of what is rendered. */
  sentinelVisible: boolean;
  /** The reader moved the page themselves, rather than us correcting the anchor. */
  readerScrolled: boolean;
}): boolean {
  if (args.gesture) return true;
  return args.sentinelVisible && args.readerScrolled;
}

/**
 * True when a continuation cannot make progress: the server repeated a cursor (`sent` or one already
 * consumed), or dropped the cursor of a cursor-paged stream while still reporting more. Page-numbered
 * streams (no cursor sent, none returned) always progress.
 */
export function isStalledCursor(
  sent: string | null,
  res: { hasNextPage?: boolean; nextCursor?: string | null; retryRead?: string | null },
  seen: ReadonlySet<string>
): boolean {
  if (!res.hasNextPage) return false;
  // A response that names a read to retry is not a stall (22 Dec). The server used to say "retry" only by promising
  // more and handing nothing back, which is the same shape as a cursor that never advanced - so the client read a
  // retry as the end of the list. The explicit field is the difference, and it wins over the shape.
  if (res.retryRead) return false;
  if (res.nextCursor) return res.nextCursor === sent || seen.has(res.nextCursor);
  return sent !== null;
}

/**
 * What a continuation response does to the cursor the page holds (owner, 15 Dec, via main).
 *
 * The server issues the cursor and the page passes it back unchanged. When a page that already sent a cursor comes back
 * saying there is more but handing none, the position is unknown - and clearing the held cursor to null is how the next
 * request goes out with no cursor, which the server answers as the first rung (a reset). So the held cursor is KEPT and
 * the load is reported as `missing`: the page shows Retry at this same continuation, never an endless spinner and never a
 * restart. A first page (nothing sent) with no cursor is just a list with nothing to continue, and is not `missing`.
 */
export function nextContinuation(
  sent: string | null,
  res: { hasNextPage?: boolean; nextCursor?: string | null }
): { cursor: string | null; missing: boolean } {
  // Known shape, and the condition under which it becomes a defect (22 Dec 2026).
  //
  // `sent !== null` means a response with `hasNextPage: true` and no cursor on a FIRST continuation (nothing sent yet)
  // is not treated as missing: the page counter advances with no cursor to carry, so the client walks bare `page=N`
  // requests. That is safe today only because the sole route that bounds a bare page number is `/api/jobs/search`
  // (400, OFFSET_PAGE_OUT_OF_RANGE, past page 100), and this client does not call it; the route it does call,
  // `/api/jobs/recommended`, has no page bound at all and a pool capped at RECOMMENDED_POOL_SIZE (500 rows), so a page
  // number there cannot run the offset away.
  //
  // Whoever adds a bound to `/api/jobs/recommended` has to change this line first, and the change is not one line:
  // dropping the `sent !== null` guard stops the walk, and 18 cells in `src/app/jobs/__tests__/jobsPaginationIntegration.test.tsx`
  // model a server that answers "more, no cursor" and page by number, so they stop with it. Their fixtures cannot be
  // fixed by inventing a cursor string either - the client PARSES the cursor it is handed, and a fake throws
  // `RangeError: Invalid time value` inside the page's fetch. A real fix needs an encoded cursor in the harness.
  const missing = Boolean(res.hasNextPage) && !res.nextCursor && sent !== null;
  return { cursor: missing ? sent : (res.nextCursor ?? null), missing };
}
