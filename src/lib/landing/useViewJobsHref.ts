"use client";

import { useEffect, useState } from "react";
import { VIEW_JOBS_AUTH_HREF, viewJobsHrefFor } from "./viewJobsHref";

/**
 * The landing CTA's destination, once the page can tell whether the visitor has a session.
 *
 * The landing is a client component, so there is no request to read a session from: the check happens in the browser,
 * against the auth cookie Supabase already sets. That is the same test the jobs page uses for its own first-paint
 * decision (src/app/jobs/page.tsx), and it costs no request - the alternative, asking the server, would make a static
 * landing page dynamic for one href.
 *
 * Before the effect runs, the value is VIEW_JOBS_AUTH_HREF - today's destination. A reader with a session therefore
 * never sees the demo link, and a guest sees sign-up for the instant before hydration and the demo after it.
 */
const SESSION_COOKIE = /(^|;\s*)sb-[^=;]*-auth-token(\.\d+)?=/;

/** Does this cookie string carry a Supabase session? Exported so the rule can be tested without a DOM. */
export function hasSessionCookie(cookie: string): boolean {
  return SESSION_COOKIE.test(cookie || "");
}

export function useViewJobsHref(): string {
  const [href, setHref] = useState(VIEW_JOBS_AUTH_HREF);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const next = viewJobsHrefFor(hasSessionCookie(document.cookie));
    setHref((current) => (current === next ? current : next));
  }, []);

  return href;
}
