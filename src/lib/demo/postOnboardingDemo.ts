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

/** The moment this shipped. An account whose onboarding completed before it does not get the demo. */
export const POST_ONBOARDING_DEMO_SINCE = "2026-12-15T00:00:00.000Z";

/** Per-account, so two accounts in one browser each get their own once. */
export function postOnboardingDemoKey(userId: string): string {
  return `cm_post_onboarding_demo_dismissed:${userId}`;
}

export interface PostOnboardingDemoInput {
  /** profiles.onboarding_completed_at for this account, or null when it is not recorded. */
  onboardingCompletedAt: string | null | undefined;
  /** Whether this account has already been shown (or dismissed) the post-onboarding demo in this browser. */
  dismissed: boolean;
  /** Whether the account has a confirmed resume. No resume, no scores, so no demo. */
  hasResume: boolean;
  /** Whether the demo is switched on at all. */
  enabled: boolean;
}

/**
 * The whole rule, in one place, with no clock and no storage in it so it can be tested directly.
 *
 * Unknown completion time means NO demo: an account whose completion we cannot date is exactly the long-standing
 * reader this must not surprise.
 */
export function shouldRunPostOnboardingDemo(input: PostOnboardingDemoInput, since: string = POST_ONBOARDING_DEMO_SINCE): boolean {
  if (!input.enabled || input.dismissed || !input.hasResume) return false;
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
