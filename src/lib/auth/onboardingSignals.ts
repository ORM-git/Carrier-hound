/**
 * src/lib/auth/onboardingSignals.ts
 *
 * The decision half of `evaluateAccountOnboarding`, split out so it can be exercised without a database.
 *
 * Why the preferences row is a precondition and not just one more signal (measured 16-25 Dec 2026):
 *
 * From 16 Dec 2026 a new account pays before it onboards (owner's order that day), so a signup no longer walks
 * through /onboarding on its way to the feed. What it does instead is land on /pricing, then on /jobs, and from the
 * feed's own resume prompt on /resume - which writes `candidate_profiles.confirmed_at`. That single row used to make
 * the account read as "completed", which opened the real feed to a reader who had never answered a single
 * preference question. The feed is built FROM `user_preferences`: roles are its relevance predicate and
 * country/country_code are its bound. With no row there is neither, so the feed served the newest 500 jobs
 * corpus-wide with every card pinned to the 35 display floor.
 *
 * So: a resume, a legacy name, or a stored parse proves the reader did onboarding work - it does not prove the feed
 * has anything to rank with. "Completed" now means "we can build this reader's feed", which needs a live preferences
 * row carrying at least one role.
 *
 * Fail-open is preserved exactly as before: a read that failed answers "unknown", and every gate treats "unknown" as
 * "do not block" rather than as "incomplete".
 */

export type AccountOnboardingState = "completed" | "incomplete" | "unknown";

export interface OnboardingSignals {
  /** A live user_preferences row exists AND carries at least one role. The feed's own precondition. */
  hasFeedPreferences: boolean;
  /** user_preferences.onboarding_completed === true (the reader pressed Finish at least once). */
  preferencesCompleted: boolean;
  /** profiles.onboarding_completed_at, or a substantive legacy profile (a name or saved target roles). */
  profileCompleted: boolean;
  /** candidate_profiles carries a confirmation stamp, skills, raw resume text or parsed experience. */
  candidateCompleted: boolean;
  /** A resume uploaded at onboarding Step 2 that was actually read (usable parse). */
  resumeCompleted: boolean;
  /** At least one read failed. A failed read is not evidence about the reader. */
  readFailed: boolean;
}

export function onboardingStateFromSignals(signals: OnboardingSignals): AccountOnboardingState {
  const { hasFeedPreferences, preferencesCompleted, profileCompleted, candidateCompleted, resumeCompleted } = signals;

  // A finished preferences row is the strongest answer there is, but only when it can actually feed the feed: a row
  // written by the completion marker alone (user_id, onboarding_completed, updated_at - see
  // markAccountOnboardingCompleted) has no roles, and an account holding one is exactly the reader this rule exists
  // to send back to the preferences step.
  if (preferencesCompleted && hasFeedPreferences) return "completed";

  // Every other signal is onboarding WORK, and it counts once the preferences the feed needs are on the account.
  if (hasFeedPreferences && (profileCompleted || candidateCompleted || resumeCompleted)) return "completed";

  return signals.readFailed ? "unknown" : "incomplete";
}
