/**
 * The post-onboarding demo: once, for a reader who has just finished onboarding (owner, 15 Dec).
 *
 * The funnel he described, in his order: view jobs, sign up, onboarding and resume, then the demo, then pricing, and
 * if they come back, one job open and the rest masked. So the demo no longer runs before sign-up - it runs for a
 * signed-in reader straight after onboarding, over their own scored rows.
 *
 * WHO SEES IT, and why it is keyed to the onboarding timestamp rather than to a marker alone (main's decision,
 * 15 Dec): only readers who FINISH onboarding after this change. A marker on its own would give the demo to every
 * existing reader on their next /jobs visit, including people who have been using the product for weeks and never
 * asked for a tour. Keyed to completion, someone who signed up this morning and finishes tonight still gets it once.
 *
 * THE DISMISSAL KEY IS NEW ON PURPOSE. A reader who dismissed the old first-run tour has never seen this one;
 * reusing the old key would silently exclude exactly the people who were paying attention.
 */

/**
 * The moment this shipped: the deploy time, not a calendar boundary.
 *
 * It is a fixed constant rather than a rolling value (main, 15 Dec) because the population it defines has to be stable
 * and auditable: every account that finishes onboarding after this instant gets the demo once, and every account that
 * finished before it gets nothing new. It is deliberately a little BEFORE the merge, so a reader who completes during
 * the deploy is inside it rather than falling through a gap.
 *
 * The first value here was midnight UTC, which was wrong in a way worth remembering: at 19:40Z on 14 Dec that cutoff
 * was five hours in the future, so every reader who finished onboarding that night - including the test account for
 * the walk - completed BEFORE it and was excluded. The feature would have shipped dark, and the walk would have
 * reported a working feature as broken.
 */
export const POST_ONBOARDING_DEMO_SINCE = "2026-12-14T19:30:00.000Z";

/** Per-account, so two accounts in one browser each get their own once. */
export function postOnboardingDemoKey(userId: string): string {
  return `cm_post_onboarding_demo_dismissed:${userId}`;
}

export interface PostOnboardingDemoInput {
  /** profiles.onboarding_completed_at for this account, or null when it is not recorded. */
  onboardingCompletedAt: string | null | undefined;
  /** Whether this account has already been shown (or dismissed) the post-onboarding demo in this browser. */
  dismissed: boolean;
  /* No "are there scores" field here: the demo scores its own ten rows, so asking the FEED whether it has a
     score asks a different question about a different set of rows. Measured on live 15 Dec (careermonke demo 1245,
     build 71203997): the demo read returned ten scored rows while the feed showed "Not scored yet" on every card, so
     this gate said no and the reader got the four-step welcome instead of the demo. */
  /** Whether the demo is switched on at all. */
  enabled: boolean;
}

/**
 * The pool a tour mints from is fixed the moment the tour starts.
 *
 * Measured on live (15 Dec, build 8bc9ea38d64e, a brand-new account): the demo session was minted twice, 1990ms and
 * then 2726ms, the second starting 3ms after the feed's third page landed. The page recomputes the reader's top forty
 * from `liveJobs`, the demo hook keys its session on those ids, and a later feed page that changes the top forty
 * therefore asks for a new session - a second mint, and a second set of ten rows, for a tour whose ten are already on
 * screen. The tour lasts fifteen minutes and is one showing, so the pool is a snapshot, not a live query: the first
 * non-empty pool wins and every later answer is ignored until the tour ends.
 */
export function keepDemoPool(current: readonly string[], next: readonly string[]): readonly string[] {
  return current.length > 0 ? current : next;
}

/**
 * The whole rule, in one place, with no clock and no storage in it so it can be tested directly.
 *
 * Unknown completion time means NO demo: an account whose completion we cannot date is exactly the long-standing
 * reader this must not surprise.
 */
export function shouldRunPostOnboardingDemo(input: PostOnboardingDemoInput, since: string = POST_ONBOARDING_DEMO_SINCE): boolean {
  if (!input.enabled || input.dismissed) return false;
  const completed = input.onboardingCompletedAt ? Date.parse(input.onboardingCompletedAt) : NaN;
  const cutoff = Date.parse(since);
  if (!Number.isFinite(completed) || !Number.isFinite(cutoff)) return false;
  return completed >= cutoff;
}

/** Browser-side helpers. Every one of them is a no-op outside the browser or when storage is unavailable. */
export function isPostOnboardingDemoDismissed(userId: string | null | undefined): boolean {
  if (!userId || typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(postOnboardingDemoKey(userId)) === "1";
  } catch {
    // Storage refused: treat it as dismissed. Showing a demo that cannot be marked as seen would repeat it forever.
    return true;
  }
}

export function markPostOnboardingDemoSeen(userId: string | null | undefined): void {
  if (!userId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(postOnboardingDemoKey(userId), "1");
  } catch {}
}

/**
 * What the page should do with the demo, given the feed's state - the one place the wait/decide choice lives.
 *
 * "wait" is only for a feed that is still loading. Once the feed has settled the answer is final: either row 0 carries
 * a number and the demo can be judged, or it does not and this reader gets "none". The first version left the wait as
 * the only exit that set nothing, so a reader whose feed settled without a numeric score stayed pending forever - and
 * because the legacy welcome is gated on the decision being "none", that reader got neither the demo nor the welcome.
 * Worse than either, and a regression for readers who get the welcome today (main, 15 Dec).
 */
export type PostDemoGate = "wait" | "ready" | "none";

export function resolvePostDemoGate(input: { loading: boolean; rows: number | null | undefined }): PostDemoGate {
  if (input.loading) return "wait";
  // "ready" is the feed answering with rows, which is all the demo needs: it brings its own scored rows.
  return typeof input.rows === "number" && input.rows > 0 ? "ready" : "none";
}

/**
 * The same question, asked with the one fact the page has and this function did not: has the feed been asked at all?
 *
 * Main, 19 Dec, from the live walk on an account that had just finished preferences and resume: the post-onboarding
 * tour never started, the per-user stamp was never written, and the completion date was inside the window - so the gate
 * should have opened. What it read was a page that had settled with ZERO rows before its first request had even left:
 * `loading` false and `rows` 0 is the state during bootstrap, and the old gate called that a final "none". First answer
 * wins for good (resolvePostDemoOwner), so one transient zero-row paint killed the tour for that reader, permanently,
 * on the one visit it was supposed to run.
 *
 * So: no request yet means WAIT, not "none". A reader whose feed really is empty after a real request still gets
 * "none", which is what the ceiling and the welcome need.
 */
export function resolvePostDemoGateFromPage(input: {
  loading: boolean;
  rows: number | null | undefined;
  /** When the feed's first request left, or null while it has not. */
  requestStartedAt: number | null;
}): PostDemoGate {
  if (input.requestStartedAt === null) return "wait";
  return resolvePostDemoGate({ loading: input.loading, rows: input.rows });
}

/**
 * The bounded wait on that decision, and the one-way rule that ends it.
 *
 * While the decision is pending the legacy welcome stays shut, which is right - but a pending decision that never
 * resolves leaves the reader with neither tour. So the wait has a ceiling, and the first answer wins for good:
 * whichever tour resolves first owns this reader, and the other can never start afterwards.
 *
 * Measured on live (15 Dec, 1440 only): the welcome opened at 3s and the demo started at 4.5s, so a fresh reader got
 * both overlays at once, with the demo's anchor card covered by the welcome.
 *
 * 3000ms is a CHOSEN ceiling, not a measured one (main, 15 Dec): it sits in the family of the tour's own 2.5s anchor
 * wait, and it starts only once the feed has settled with a scored row - the moment the demo's answer is one status
 * read away - so it never cuts a slow feed short.
 */
export const POST_DEMO_DECISION_CEILING_MS = 3000;

export type PostDemoDecision = "pending" | "demo" | "none";

/** First answer wins: a late demo must not start behind an open welcome, and a late "none" must not close one. */
export function resolvePostDemoOwner(current: PostDemoDecision, next: "demo" | "none"): PostDemoDecision {
  return current === "pending" ? next : current;
}

/**
 * Who owns this reader's first tour, once the status read has answered.
 *
 * "Already shown the demo" is not "the demo does not apply": it means the demo already IS this reader's first tour, so
 * the legacy welcome is not a second act for them. Measured on live (15 Dec, 97e58c67, 1440): the demo played and
 * completed, and the very next /jobs load opened the legacy welcome - two tours for one reader, in sequence rather
 * than at once. 390 was clean because the legacy welcome is desktop-only.
 */
export function postDemoOwnsFirstTour(input: { run: boolean; alreadySeen: boolean }): boolean {
  return input.run || input.alreadySeen;
}
