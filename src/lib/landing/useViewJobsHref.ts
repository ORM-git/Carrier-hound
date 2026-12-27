"use client";

import { useEffect, useState } from "react";
import { VIEW_JOBS_GUEST_HREF } from "./viewJobsHref";

/**
 * The landing CTA's destination, once the page can tell whether the visitor has a session.
 *
 * The landing is a client component, so there is no request to read a session from: the check happens in the browser,
 * against the auth cookie Supabase already sets. That is the same test the jobs page uses for its own first-paint
 * decision (src/app/jobs/page.tsx), and it costs no request - the alternative, asking the server, would make a static
 * landing page dynamic for one href.
 *
 * The signed-in destination is passed in rather than imported, because the landing has to keep naming it itself: the
 * owner's landing guards (scripts/test-landing-top-artifact.ts, scripts/test-landing-feature-cta.ts) assert that
 * src/app/page.tsx contains VIEW_JOBS_AUTH_HREF, and that guard is his rule that the landing is his HTML exactly. A
 * hook that hid the constant inside itself would pass the href around while failing his check, so the constant stays
 * in the page and this function takes it as the value a reader with a session gets.
 *
 * Before the effect runs, the value is that argument - today's destination. A reader with a session therefore never
 * sees the guest's link. Since 19 Dec both values are the sign-up form (owner: "view job ke baad sign up"), so what
 * changes on hydration is only the `next` the form carries: /jobs for a session, the demo's marked entry for a guest.
 */
const SESSION_COOKIE = /(^|;\s*)sb-[^=;]*-auth-token(\.\d+)?=/;

/** Does this cookie string carry a Supabase session? Exported so the rule can be tested without a DOM. */
export function hasSessionCookie(cookie: string): boolean {
  return SESSION_COOKIE.test(cookie || "");
}

export function useViewJobsHref(signedInHref: string): string {
  const [href, setHref] = useState(signedInHref);

  useEffect(() => {
    if (typeof document === "undefined") return;
    // The value it is given is the signed-in destination; a visitor with no session gets the guest's, which carries
    // the demo's marked entry so sign-up hands them to the category chooser.
    const next = hasSessionCookie(document.cookie) ? signedInHref : VIEW_JOBS_GUEST_HREF;
    setHref((current) => (current === next ? current : next));
  }, [signedInHref]);

  return href;
}

