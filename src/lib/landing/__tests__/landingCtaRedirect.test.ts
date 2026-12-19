/**
 * Owner walk, 19 Dec: a guest pressing the landing's job CTA reached the sign-up form with the category pick and the
 * demo skipped. The CTA is rendered with the signed-in destination and only swapped to the demo after hydration, so
 * the guest's first click could always beat the swap. The server now decides it, and this pins the rule.
 */
import { describe, expect, it } from "vitest";
import { landingCtaRedirectTarget, VIEW_JOBS_DEMO_HREF } from "../viewJobsHref";

const CTA = (extra = "") => new URL(`https://careermonke.com/signup?next=%2Fjobs${extra}`);
const LANDING = "https://careermonke.com/";

describe("a landing job CTA clicked by a guest lands on the demo", () => {
  it("redirects the CTA's own URL, clicked from the landing, for a request with no session", () => {
    expect(landingCtaRedirectTarget(CTA(), LANDING, false)).toBe(VIEW_JOBS_DEMO_HREF);
    expect(VIEW_JOBS_DEMO_HREF).toBe("/demo");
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
