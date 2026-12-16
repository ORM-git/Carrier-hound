import { DEMO_FUNNEL_ENABLED_AT_BUILD } from "@/lib/demo/demoFunnelFlag";

/**
 * Every landing "View Jobs" / "Apply" / "Explore jobs" CTA points here.
 *
 * Owner, 16 Dec 2026: the flow is view job, category, demo, then signup - so a visitor with no account should land on
 * the demo's category step, not the sign-up form.
 *
 * Owner, same day, and the constraint that shapes this file: "agar koi landing page me sign in he ... agar he to thk
 * he" - a reader who already has an account must see exactly what they see today. So the destination depends on
 * whether there is a session, and the two cases are the two constants below. Nothing here decides which one applies:
 * the landing asks (src/lib/landing/useViewJobsHref.ts) and passes the answer.
 */

/** Today's destination for a reader with a session. Unchanged, deliberately: he was explicit about it. */
export const VIEW_JOBS_SIGNUP_HREF = "/signup?next=%2Fjobs";

/**
 * The guest's destination: the demo's category step. Public, served from a pinned sample
 * (src/lib/demo/demoSample.ts), so nothing behind this link needs an account.
 */
export const VIEW_JOBS_DEMO_HREF = "/demo";

/** The CTA's destination, by whether the visitor has a session. */
export function viewJobsHrefFor(signedIn: boolean): string {
  return signedIn ? VIEW_JOBS_SIGNUP_HREF : VIEW_JOBS_DEMO_HREF;
}

/**
 * The value the landing renders before it can ask - and the one a reader with a session keeps.
 *
 * It is the sign-up destination rather than the demo on purpose: the first paint happens before any cookie can be
 * read, so whichever value sits here is briefly shown to everyone. Showing the demo to a signed-in reader would break
 * his rule for a moment; showing sign-up to a guest for the same moment is the behaviour they have today. So the safe
 * value wins the first paint, and a guest's anchors are swapped to the demo the instant the check answers.
 */
export const VIEW_JOBS_AUTH_HREF = viewJobsHrefFor(true);

// Still resolved at build time, so a stale flag cannot make the landing disagree with itself; it no longer decides
// anything about the CTA.
export const VIEW_JOBS_FLAG_AT_BUILD = DEMO_FUNNEL_ENABLED_AT_BUILD;
