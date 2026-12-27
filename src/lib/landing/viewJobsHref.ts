import { DEMO_FUNNEL_ENABLED_AT_BUILD } from "@/lib/demo/demoFunnelFlag";
import { demoEntryHref } from "@/lib/demo/demoFunnel";

/**
 * Every landing "View Jobs" / "Apply" / "Explore jobs" CTA points here.
 *
 * Owner, 19 Dec 2026 (app chat): "view job ke baad sign up ke baad catagory choose then view demo me 5 then payment
 * then onboarding" - sign-up comes first now. So a visitor with no account lands on the sign-up form, carrying the
 * demo's own entry as where sign-up hands them: the category chooser, then the demo, then payment. That reverses the
 * 16 Dec "view job, category, demo, then signup", which is why the guest constant below is a sign-up URL and not
 * /demo.
 *
 * Owner, same day, and the constraint that still shapes this file: "agar koi landing page me sign in he ... agar he to
 * thk he" - a reader who already has an account must see exactly what they see today. So the destination depends on
 * whether there is a session, and the two cases are the two constants below. Nothing here decides which one applies:
 * the landing asks (src/lib/landing/useViewJobsHref.ts) and passes the answer.
 */

/** Today's destination for a reader with a session. Unchanged, deliberately: he was explicit about it. */
export const VIEW_JOBS_SIGNUP_HREF = "/signup?next=%2Fjobs";

/**
 * The guest's destination: the sign-up form, carrying the demo's marked entry as where sign-up hands them.
 *
 * The account comes first in the 19 Dec order, so this is a sign-up URL and nothing else. Its `next` is the same
 * /demo?demo=1 arrival the funnel already uses (demoEntryHref): sign-up lands on the category chooser, the auth gate
 * recognises the marker instead of wrapping the reader into /start, and the chooser opens the tour once a category is
 * picked. Composed from that helper rather than typed out, so the two cannot drift apart.
 */
export const VIEW_JOBS_GUEST_HREF = `/signup?next=${encodeURIComponent(demoEntryHref())}`;

/** The CTA's destination, by whether the visitor has a session. */
export function viewJobsHrefFor(signedIn: boolean): string {
  return signedIn ? VIEW_JOBS_SIGNUP_HREF : VIEW_JOBS_GUEST_HREF;
}

/**
 * The value the landing renders before it can ask - and the one a reader with a session keeps.
 *
 * It is the sign-up destination rather than the guest's on purpose: the first paint happens before any cookie can be
 * read, so whichever value sits here is briefly shown to everyone. Showing the guest's link to a signed-in reader
 * would break his rule for a moment; showing sign-up to a guest for the same moment is the behaviour they have today,
 * and since 19 Dec both values are sign-up anyway - the only difference is which `next` they carry. So the safe value
 * wins the first paint, and a guest's anchors are swapped the instant the check answers.
 */
export const VIEW_JOBS_AUTH_HREF = viewJobsHrefFor(true);

// Still resolved at build time, so a stale flag cannot make the landing disagree with itself; it no longer decides
// anything about the CTA.
export const VIEW_JOBS_FLAG_AT_BUILD = DEMO_FUNNEL_ENABLED_AT_BUILD;

/**
 * Where a landing job CTA must actually land, decided on the server.
 *
 * Owner walk, 19 Dec: the CTAs above are rendered with the signed-in destination and swapped to the guest's only
 * after hydration, so a guest who clicks one before that swap - or on a slow connection, where hydration is late -
 * reaches the sign-up form carrying the signed-in destination, and sign-up then hands them to /jobs with the category
 * pick and the demo skipped. That is the order he ruled out ("view job, sign up, category, demo"), and it was a race
 * the page could never win reliably.
 *
 * The server settles it instead: a request for the CTA's own URL, with no session, is answered with the guest's
 * destination - sign-up carrying the demo's marked entry. The CTA is the only thing that carries `next=/jobs`, so
 * nothing else that asks for sign-up is affected, and a reader with a session is never redirected. Since 19 Dec both
 * answers are the sign-up form, so the race can no longer skip the account step; this rule is what decides which
 * destination sign-up hands the reader afterwards.
 */
export const LANDING_CTA_NEXT = "/jobs";

/** Is this referer the site's own landing page? */
function isLandingReferer(referer: string | null, requestOrigin: string): boolean {
  if (!referer) return false;
  try {
    const ref = new URL(referer);
    if (ref.origin !== requestOrigin) return false;
    return ref.pathname === "/" || ref.pathname === "";
  } catch {
    return false;
  }
}

/**
 * The landing CTA's shape, and nothing else.
 *
 * The auth suite owns /signup and pins what must not redirect: a guest arriving with a query string the server cannot
 * use still gets the page (signupSignedInRedirect.test.ts, "serves the page to a guest carrying no cookie at all on a
 * query-string arrival"). A rule keyed on `next=/jobs` alone took that request too, so the rule is narrowed to the one
 * request it was written for: the CTA's own URL - `next` and nothing else - clicked from the site's own landing page.
 * Anything else, including every arrival the auth flow already handles, is left exactly as it was.
 */
export function landingCtaRedirectTarget(
  requestUrl: URL,
  referer: string | null,
  hasSession: boolean
): string | null {
  if (requestUrl.pathname !== "/signup") return null;
  if (requestUrl.searchParams.get("next") !== LANDING_CTA_NEXT) return null;
  if (hasSession) return null;
  // Only `next`: an arrival carrying anything else is the auth flow's, not the CTA's.
  if ([...requestUrl.searchParams.keys()].length !== 1) return null;
  if (!isLandingReferer(referer, requestUrl.origin)) return null;
  return VIEW_JOBS_GUEST_HREF;
}
