/**
 * The funnel half of the signup catch-up (the PostHog half lives in PostHogProvider).
 *
 * /auth/callback exchanges the code and replaces the route with /onboarding inside a second, so a signup can
 * happen before there is a consent record to write a funnel row under. Claiming there spent the once-only claim
 * on a row that was never written, and the signup disappeared from the funnel numbers for good. The callback now
 * claims only when it can write; the first page load that can write claims here instead: signup only, once per
 * user per browser, never a login.
 */
import { hasAnalyticsConsent, trackFunnelEvent } from "@/lib/analytics/funnel";
import { claimNewSignup } from "@/lib/analytics/signInOnce";

type SignupUser = {
  id?: string;
  created_at?: string;
  last_sign_in_at?: string;
  email_confirmed_at?: string;
  confirmed_at?: string;
};

/** True when this page load recorded the signup. False covers no consent, an old account, and an already-recorded one. */
export function claimAndTrackSignupOnLoad(
  user: SignupUser | null | undefined,
  path = "/onboarding"
): boolean {
  try {
    // trackFunnelEvent is a no-op without consent, so claiming before this check would spend the claim on a
    // row that is never written.
    if (!hasAnalyticsConsent()) return false;
    if (claimNewSignup("funnel", user) !== "signup") return false;
    trackFunnelEvent("signup_completed", {
      path: path.startsWith("/") && !path.includes("?") ? path : "/onboarding",
    });
    return true;
  } catch {
    return false;
  }
}
