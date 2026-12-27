// @vitest-environment jsdom
// The funnel signup is claimed only when it can be written, and recorded on the first page load that can.
import { beforeEach, describe, expect, it, vi } from "vitest";

const funnel = vi.hoisted(() => ({ hasAnalyticsConsent: vi.fn(), trackFunnelEvent: vi.fn() }));
vi.mock("@/lib/analytics/funnel", () => funnel);

import { claimAndTrackSignupOnLoad } from "../signupFunnel";
import { __resetSignInOnceForTests } from "../signInOnce";

const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

beforeEach(() => {
  localStorage.clear();
  __resetSignInOnceForTests();
  funnel.hasAnalyticsConsent.mockReset();
  funnel.trackFunnelEvent.mockReset();
  funnel.hasAnalyticsConsent.mockReturnValue(true);
});

describe("claimAndTrackSignupOnLoad", () => {
  it("writes the funnel signup once for a brand-new account", () => {
    const user = { id: "f1", created_at: iso(1000), last_sign_in_at: null };
    expect(claimAndTrackSignupOnLoad(user, "/onboarding")).toBe(true);
    expect(funnel.trackFunnelEvent).toHaveBeenCalledWith("signup_completed", { path: "/onboarding" });
    expect(claimAndTrackSignupOnLoad(user, "/onboarding")).toBe(false);
    expect(funnel.trackFunnelEvent).toHaveBeenCalledTimes(1);
  });

  it("does not spend the claim when there is no consent to write under", () => {
    funnel.hasAnalyticsConsent.mockReturnValue(false);
    const user = { id: "f2", created_at: iso(1000), last_sign_in_at: null };
    expect(claimAndTrackSignupOnLoad(user)).toBe(false);
    expect(funnel.trackFunnelEvent).not.toHaveBeenCalled();
    funnel.hasAnalyticsConsent.mockReturnValue(true);
    expect(claimAndTrackSignupOnLoad(user)).toBe(true);
  });

  it("is not a login: an older account records nothing", () => {
    const user = { id: "f3", created_at: iso(86_400_000), last_sign_in_at: iso(1000) };
    expect(claimAndTrackSignupOnLoad(user)).toBe(false);
    expect(funnel.trackFunnelEvent).not.toHaveBeenCalled();
  });
});
