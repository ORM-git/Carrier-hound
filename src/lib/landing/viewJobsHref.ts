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

// The literal name and the literal comparison are both load-bearing. Next inlines only a static
// `process.env.NEXT_PUBLIC_X` access - a computed key ships a webpack process shim, so the browser read is undefined
// and the CTA would take the sign-up branch even with the variable set. And the flag registry is strict_one, so the
// exact value is "1"; "true" would leave this CTA on sign-up while the API routes answer 404.
export const VIEW_JOBS_AUTH_HREF = viewJobsHrefFor(process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED === "1");
