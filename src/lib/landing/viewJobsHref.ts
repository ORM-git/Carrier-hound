import { DEMO_FUNNEL_ENABLED_AT_BUILD } from "@/lib/demo/demoFunnelFlag";

/**
 * Every landing "View Jobs" / "Apply" / "Explore jobs" CTA points here.
 *
 * Owner, 14 Dec: a guest should see the product before being asked to sign up, so the CTA opens the demo. But the
 * landing is a static export and cannot read the runtime server flag (NEXT_PUBLIC_GUEST_DEMO_ENABLED), so this build-time
 * public flag is set alongside it: while the funnel is dark the CTA goes exactly where it went before, and flipping
 * the flag is the single moment the funnel goes live instead of two moments that can drift apart.
 *
 * /demo still falls back to the sign-up path when the demo routes answer 404 - that is the second line of defence for
 * a guest who reaches the route directly.
 */
/** The pre-demo destination: sign up first, then /jobs. */
export const VIEW_JOBS_SIGNUP_HREF = "/signup?next=%2Fjobs";

export function viewJobsHrefFor(demoFunnelOn: boolean): string {
  return demoFunnelOn ? "/demo" : VIEW_JOBS_SIGNUP_HREF;
}

// Resolved through the same function the demo routes use (src/lib/demo/demoFunnelFlag.ts), at build time: the landing
// is a static export and its primary CTA is decided when the HTML is written, so this must stay static. Two readers of
// one flag with two spellings is how a CTA ends up advertising a demo the API refuses.
export const VIEW_JOBS_AUTH_HREF = viewJobsHrefFor(DEMO_FUNNEL_ENABLED_AT_BUILD);
