/**
 * Owner walk, 19 Dec: a guest pressing the landing's job CTA reached the sign-up form carrying the signed-in
 * destination, so sign-up handed them to /jobs with the category pick and the demo skipped. The CTA is rendered with
 * the signed-in destination and only swapped after hydration, so the guest's first click could always beat the swap.
 * The server now decides it, and this pins the rule.
 *
 * Owner, 19 Dec, later the same day: "view job ke baad sign up ke baad catagory choose then view demo me 5 then
 * payment then onboarding" - the guest's answer is the sign-up form either way, and what the server decides is which
 * destination that form hands them afterwards: the demo's marked entry, never /jobs.
 */
import { describe, expect, it } from "vitest";
import { landingCtaRedirectTarget, VIEW_JOBS_GUEST_HREF } from "../viewJobsHref";
import { isDemoEntryTarget } from "@/lib/demo/demoFunnel";

const CTA = (extra = "") => new URL(`https://careermonke.com/signup?next=%2Fjobs${extra}`);
const LANDING = "https://careermonke.com/";

describe("a landing job CTA clicked by a guest lands on sign-up, carrying the demo's entry", () => {
  it("redirects the CTA's own URL, clicked from the landing, for a request with no session", () => {
    const target = landingCtaRedirectTarget(CTA(), LANDING, false);
    expect(target).toBe(VIEW_JOBS_GUEST_HREF);
    // A sign-up form, not the demo: the account comes first in the 19 Dec order.
    const url = new URL(String(target), "https://careermonke.com");
    expect(url.pathname).toBe("/signup");
    // And the destination it hands the reader is the demo's own marked chooser, so sign-up continues to the category
    // step instead of to /jobs.
    expect(isDemoEntryTarget(url.searchParams.get("next"))).toBe(true);
    expect(url.searchParams.get("next")).toBe("/demo?demo=1");
  });

  it("never redirects a reader who has a session, whose destination today is the sign-up form", () => {
    expect(landingCtaRedirectTarget(CTA(), LANDING, true)).toBeNull();
  });

  it("leaves every other sign-up request alone", () => {
    // No next, another next, another path: all untouched.
    expect(landingCtaRedirectTarget(new URL("https://careermonke.com/signup"), LANDING, false)).toBeNull();
    expect(landingCtaRedirectTarget(new URL("https://careermonke.com/signup?next=%2Fpricing"), LANDING, false)).toBeNull();
    expect(landingCtaRedirectTarget(new URL("https://careermonke.com/login?next=%2Fjobs"), LANDING, false)).toBeNull();
    expect(landingCtaRedirectTarget(new URL("https://careermonke.com/?next=%2Fjobs"), LANDING, false)).toBeNull();
  });

  /**
   * The auth suite owns /signup and pins this exact arrival: a guest with a query string the server cannot use still
   * gets the page (signupSignedInRedirect.test.ts). A rule keyed on next=/jobs alone took it; the CTA's shape does not.
   */
  it("does not take an arrival that carries anything besides next, which is the auth flow's", () => {
    expect(landingCtaRedirectTarget(CTA("&reason=link_unusable"), LANDING, false)).toBeNull();
    expect(landingCtaRedirectTarget(CTA("&plan=pro"), LANDING, false)).toBeNull();
  });

  it("does not take a CTA-shaped arrival that did not come from the landing", () => {
    expect(landingCtaRedirectTarget(CTA(), null, false)).toBeNull();
    expect(landingCtaRedirectTarget(CTA(), "https://careermonke.com/jobs", false)).toBeNull();
    expect(landingCtaRedirectTarget(CTA(), "https://elsewhere.example/", false)).toBeNull();
  });
});
