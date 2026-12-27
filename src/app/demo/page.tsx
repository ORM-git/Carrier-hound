"use client";

/**
 * /demo is the guest demo's address, and it is the jobs page.
 *
 * Owner, 16 Dec 2026, his order: view job, category, demo, then signup. So a guest reaches the demo without an
 * account, and this is the address the landing's View job CTA points at.
 *
 * The demo is not a second page: src/app/jobs/page.tsx reads its own mode from the path ("The demo is this same page at
 * a different address (/demo), so the page reads its own mode from the path rather than taking a prop") and already
 * handles /demo?category=..., the tour's URL. This module used to be the retired-demo redirect: a client-side replace
 * to /jobs on mount, which is what sent every guest from /demo to /login?returnTo=/jobs even after the gate had been
 * opened for them. That redirect is gone; the page below is the demo.
 *
 * Nothing here may grow a second copy of the jobs page. A re-export is the whole file on purpose: any logic that lives
 * here would be logic the /jobs address does not get, and the two addresses have to stay one page.
 */

export { default } from "@/app/jobs/page";
