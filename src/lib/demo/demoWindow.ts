/**
 * The demo window: which of the demo's cards are open while the tour is running.
 *
 * Owner, 15 Dec: after a resume upload, while the demo is running, the feed should show the top six or seven cards
 * fully open - real logos, names, places, salaries - and drop back to one open card at the top once the reader comes
 * back from pricing. One open card proves the product with a single row; a screenful proves it with a page.
 *
 * WHERE THE STATE LIVES. Not in a flag of its own. The window is the demo's own session: the server mints the ten rows
 * into a signed token and writes the one-shot record when the reader finishes, and the page's demo feed is the only
 * thing that knows whether that session is running. So this module is a pure reading of two things the page already
 * has - the phase it is in, and how many rows the demo handed it - and nothing else may invent a second answer. A
 * feed that wants to know whether a card is open asks this function; it does not compare the phase itself.
 *
 * The return state is not this function's business: after pricing the server opens exactly one row by sending it
 * unmasked (comp_masked false), so that row is decided by the payload, not by a count.
 */

/** How many of the demo's cards are open while the tour runs. Six or seven, per the owner; seven of ten. */
export const DEMO_WINDOW_OPEN_CARDS = 7;

export type DemoWindowPhase = "tour" | "closed";

/**
 * How many cards the window opens, given the rows the demo actually returned.
 *
 * The count is a ceiling, never a promise: a demo that came back with three rows opens three. It never exceeds the
 * rows on screen, so no card is ever claimed open without a row behind it.
 */
export function demoOpenCardCount(phase: DemoWindowPhase, rows: number | null | undefined): number {
  if (phase !== "tour") return 0;
  const total = typeof rows === "number" && rows > 0 ? rows : 0;
  return Math.min(DEMO_WINDOW_OPEN_CARDS, total);
}

/**
 * Is the card at `index` open because the demo window is running?
 *
 * `index` is the card's position in the list the page renders, which during the tour is the demo's own order - the
 * reader's best rows first - so the open cards are the best rows, not an arbitrary seven.
 */
export function isCardOpenInDemoWindow(
  phase: DemoWindowPhase,
  index: number,
  rows: number | null | undefined
): boolean {
  if (!Number.isFinite(index) || index < 0) return false;
  return index < demoOpenCardCount(phase, rows);
}

/**
 * THE SERVER-READABLE STATE: "the tour is in progress".
 *
 * The feed route cannot infer this. post_onboarding_demo_at is written when the demo FINISHES, so anything keyed to it
 * describes the post-pricing state, which is the opposite of the tour. The tour needed its own fact, written by the one
 * route that starts the demo and cleared by the one route that ends it:
 *
 *   post_onboarding_demo_started_at   ISO timestamp, written by POST /api/jobs/demo/session on the signed-in branch
 *                                     (the mint IS the start), cleared by POST /api/demo/post-onboarding.
 *
 * It carries the token's own fifteen minutes, so a tour that is abandoned rather than finished cannot leave the feed
 * opening seven cards forever. One writer (the mint), one clearer (the finish), one reader (demoInProgress below).
 */
export const DEMO_WINDOW_TTL_MS = 15 * 60 * 1000;

export const DEMO_STARTED_KEY = "post_onboarding_demo_started_at";
export const DEMO_FINISHED_KEY = "post_onboarding_demo_at";

export function demoInProgress(
  metadata: Record<string, unknown> | null | undefined,
  now: number = Date.now()
): boolean {
  const meta = metadata || {};
  const finished = meta[DEMO_FINISHED_KEY];
  if (typeof finished === "string" && finished) return false;
  const started = meta[DEMO_STARTED_KEY];
  if (typeof started !== "string" || !started) return false;
  const at = Date.parse(started);
  if (!Number.isFinite(at)) return false;
  const age = now - at;
  return age >= 0 && age < DEMO_WINDOW_TTL_MS;
}
