import { DEMO_FUNNEL_ENABLED_AT_BUILD } from "@/lib/demo/demoFunnelFlag";

/**
 * Every landing "View Jobs" / "Apply" / "Explore jobs" CTA points here.
 *
 * Owner, 15 Dec, verbatim: "View jobs ke baad sign up ke baad onboarding and resume upload then demo then pricing
 * page". So the CTA is a sign-up again: there is no guest demo for it to open. The demo runs after sign-up, after
 * onboarding and after the resume upload, which is the post-onboarding demo on /jobs - not this route.
 *
 * The funnel flag is still read here, but only to keep the two readers of one variable honest: the routes below this
 * line no longer have a guest to serve, so the CTA does not branch on it any more. Kept as a named export because the
 * landing imports it in eight places and a missing constant would fail the build rather than the CTA.
 */
/** The destination: sign up first, then /jobs. */
export const VIEW_JOBS_SIGNUP_HREF = "/signup?next=%2Fjobs";

/**
 * One destination, whatever the flag says. The parameter is kept so the eight landing call sites and the flag's own
 * resolution stay untouched while the guest funnel is retired.
 */
export function viewJobsHrefFor(_demoFunnelOn?: boolean): string {
  return VIEW_JOBS_SIGNUP_HREF;
}

// Still resolved at build time, so a stale flag cannot make the landing disagree with itself; it no longer decides
// anything about the CTA.
export const VIEW_JOBS_AUTH_HREF = viewJobsHrefFor(DEMO_FUNNEL_ENABLED_AT_BUILD);
