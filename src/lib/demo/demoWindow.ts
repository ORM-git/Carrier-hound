/**
 * How many of the demo's ten cards are fully open while the tour runs.
 *
 * Owner, 15 Dec: "top six or seven cards fully open" for the tour, then one open card at the top once the reader is
 * back from pricing. Seven is the number he named first and the one the tour points at, so it is the number here.
 *
 * This is decided in the demo read, not in the page: the card trusts the row it is given, and `comp_masked` is the one
 * field that says whether a row may be open at all. A masked row is masked in every sense - no company, no logo, no
 * place, no pay - because the values are not in the payload for the three beyond the window, not merely hidden by CSS.
 */
export const DEMO_OPEN_CARD_COUNT = 7;

/** Is the row at this position (0-based, in the token's order) inside the open window? */
export function isDemoWindowOpen(index: number, openCount: number = DEMO_OPEN_CARD_COUNT): boolean {
  return Number.isFinite(index) && index >= 0 && index < openCount;
}

/**
 * "The tour is in progress", as one server-readable state.
 *
 * Owner, 15 Dec: the feed needs a single answer to that question - it decides whether seven cards are open or one -
 * and it must be the same answer everywhere. So it is one key in the account's auth user_metadata, with exactly one
 * writer, one clearer and one reader:
 *
 *   writer   the demo session mint, signed-in branch, in the same call that signs the ten ids
 *   clearer  /api/demo/post-onboarding, in the same write that records the finished stamp
 *   reader   isDemoTourLive, below
 *
 * It lives in user_metadata rather than a new column because the owner's rule is that schema changes are his, one at a
 * time, with a pre-check, and the auth call that already answers "who is this" carries metadata with it for free.
 */
export const DEMO_TOUR_STARTED_KEY = "post_onboarding_demo_started_at";

/**
 * The tour lives exactly as long as the session token that authorises it: fifteen minutes. After that the demo is over
 * whether or not the reader finished, because the rows it showed cannot be read any more.
 */
export const DEMO_TOUR_MS = 15 * 60 * 1000;

export interface DemoTourState {
  /** user_metadata[DEMO_TOUR_STARTED_KEY]: when the tour began, ISO. */
  startedAt?: string | null;
  /** user_metadata.post_onboarding_demo_at: when the tour was recorded finished, ISO. */
  finishedAt?: string | null;
  /** Epoch milliseconds, for tests. */
  now?: number;
}

/** One mapping from the account's metadata to the state, so no caller invents its own reading of the two keys. */
export function demoTourStateFromMetadata(metadata: Record<string, unknown> | null | undefined): DemoTourState {
  const startedAt = metadata?.[DEMO_TOUR_STARTED_KEY];
  const finishedAt = metadata?.post_onboarding_demo_at;
  return {
    startedAt: typeof startedAt === "string" && startedAt ? startedAt : null,
    finishedAt: typeof finishedAt === "string" && finishedAt ? finishedAt : null,
  };
}

/**
 * Is the tour in progress right now?
 *
 * False for every state that cannot honestly be called "in progress", and each one is a case that happens:
 * - no start recorded: nothing is running, so the feed shows the single open card it shows everyone else;
 * - a start in the future: a clock we cannot trust is not evidence of a tour, so it does not open seven cards;
 * - a start older than the token's fifteen minutes: the rows are unreadable by then, so the tour is over;
 * - finished: once the post-onboarding stamp is written the reader is in the return state, one open card, for good.
 */
export function isDemoTourLive(state: DemoTourState): boolean {
  const started = state.startedAt ? Date.parse(state.startedAt) : NaN;
  if (!Number.isFinite(started)) return false;
  const now = typeof state.now === "number" && Number.isFinite(state.now) ? state.now : Date.now();
  if (started > now) return false;
  if (now - started >= DEMO_TOUR_MS) return false;
  const finished = state.finishedAt ? Date.parse(state.finishedAt) : NaN;
  if (Number.isFinite(finished) && finished >= started) return false;
  return true;
}
