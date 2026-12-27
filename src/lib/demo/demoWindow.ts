import { OPEN_ROWS_PER_CATEGORY } from "@/lib/jobs/openRows";

/**
 * How many of the demo's ten cards are fully open while the tour runs.
 *
 * Owner, 15 Dec: "top six or seven cards fully open" for the tour, then one open card at the top once the reader is
 * back from pricing. Owner, 18 Dec, on the feed a reader who has not paid lands on: "Jo catagory pick karega uska 5
 * jobs okk", and on the demo "niche ka score b masked kardena". Five is the number, and it is one constant:
 * OPEN_ROWS_PER_CATEGORY in src/lib/jobs/openRows.ts.
 *
 * The demo is the only surface that uses it. The feed's openness is still the stored `comp_masked` flag, decided by
 * the feed routes; nothing here changes what a signed-in reader sees.
 *
 * This is decided in the demo read, not in the page: the card trusts the row it is given, and `comp_masked` is the one
 * field that says whether a row may be open at all. A masked row is masked in every sense - no company, no logo, no
 * place, no pay - because the values are not in the payload for the rows beyond the window, not merely hidden by CSS.
 */
export const DEMO_OPEN_CARD_COUNT = OPEN_ROWS_PER_CATEGORY;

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
 * The dummy tour's own finished stamp.
 *
 * Owner, 16 Dec 2026: the demo shows once, and the same follow-up screen comes back after signup with real data. Those
 * are two tours on one account, so they need two stamps - with one, finishing the dummy tour would tell the real one
 * it had already been seen, which is the opposite of what he asked for. The real tour keeps the key it has always had
 * (`post_onboarding_demo_at`); this one is the dummy's. Both live in the same user_metadata object, so no schema
 * change is involved, and both are written once and never cleared.
 */
export const DEMO_DUMMY_FINISHED_KEY = "demo_dummy_finished_at";

/**
 * The tour lives exactly as long as the session token that authorises it: fifteen minutes. After that the demo is over
 * whether or not the reader finished, because the rows it showed cannot be read any more.
 */
export const DEMO_TOUR_MS = 15 * 60 * 1000;

export interface DemoTourState {
  /** user_metadata[DEMO_TOUR_STARTED_KEY]: when the tour began, ISO. */
  startedAt?: string | null;
  /** user_metadata.post_onboarding_demo_at: when the REAL tour was recorded finished, ISO. */
  finishedAt?: string | null;
  /** user_metadata[DEMO_DUMMY_FINISHED_KEY]: when the DUMMY tour was recorded finished, ISO. */
  dummyFinishedAt?: string | null;
  /** Epoch milliseconds, for tests. */
  now?: number;
}

/** One mapping from the account's metadata to the state, so no caller invents its own reading of the two keys. */
export function demoTourStateFromMetadata(metadata: Record<string, unknown> | null | undefined): DemoTourState {
  const startedAt = metadata?.[DEMO_TOUR_STARTED_KEY];
  const finishedAt = metadata?.post_onboarding_demo_at;
  const dummyFinishedAt = metadata?.[DEMO_DUMMY_FINISHED_KEY];
  return {
    startedAt: typeof startedAt === "string" && startedAt ? startedAt : null,
    finishedAt: typeof finishedAt === "string" && finishedAt ? finishedAt : null,
    dummyFinishedAt: typeof dummyFinishedAt === "string" && dummyFinishedAt ? dummyFinishedAt : null,
  };
}

/**
 * The category the demo tours when the caller names none.
 *
 * Owner, 15 Dec: "the newest ten inside ONE category - Engineering & Software, the biggest bucket - not the whole
 * catalog", because ten unrelated fields scored against one sample profile is what put a frontend resume at 99% on a
 * Firmware Engineer.
 *
 * It lives here, and not in the session route, because the page needs the same value: the read hook keys its session
 * on the category it is about to tour, so a guest who arrives with no category and a guest whose category settles to
 * this default must key to the SAME session. Measured 20 Dec on a fresh guest load: the page minted once with no
 * category, then the resolved default changed the key and it minted a second time - 1.33-1.70s of work whose result
 * was discarded. The two mints are the same request (an absent category and this default return identical ids), so
 * they must not both be made. A guest who picks a category still mints again, which is the point of the key.
 */
export const DEMO_DEFAULT_CATEGORY = "engineering";

/**
 * Is the tour in progress right now?
 *
 * False for every state that cannot honestly be called "in progress", and each one is a case that happens:
 * - no start recorded: nothing is running, so the feed shows the single open card it shows everyone else;
 * - a start in the future: a clock we cannot trust is not evidence of a tour, so it does not open seven cards;
 * - a start older than the token's fifteen minutes: the rows are unreadable by then, so the tour is over;
 * - finished: once the post-onboarding stamp is written the reader is in the return state, one open card, for good.
 */
export function isDemoTourLive(state: DemoTourState, mode: "dummy" | "real" = "real"): boolean {
  const started = state.startedAt ? Date.parse(state.startedAt) : NaN;
  if (!Number.isFinite(started)) return false;
  const now = typeof state.now === "number" && Number.isFinite(state.now) ? state.now : Date.now();
  if (started > now) return false;
  if (now - started >= DEMO_TOUR_MS) return false;
  // Only this tour's own stamp ends this tour: the dummy tour finishing must not end the real one, which is the whole
  // reason there are two keys.
  const finishedAt = mode === "dummy" ? state.dummyFinishedAt : state.finishedAt;
  const finished = finishedAt ? Date.parse(finishedAt) : NaN;
  if (Number.isFinite(finished) && finished >= started) return false;
  return true;
}
