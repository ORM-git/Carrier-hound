/**
 * The whole test double for `@/lib/analytics/funnel`.
 *
 * A `vi.mock("@/lib/analytics/funnel", ...)` factory must name every export the module has at runtime. Mocks that
 * listed only `trackFunnelEvent` kept compiling and kept passing when `hasAnalyticsConsent` was added, until a page
 * under test pulled in a module that calls it, and then a whole suite failed on one undefined property instead of on
 * behaviour. Use this factory so the surface is named in one place.
 *
 * `funnelMock.test.ts` fails if this list falls behind the module.
 */
import { vi } from "vitest";

export function funnelMock() {
  return {
    FUNNEL_EVENTS: [
      "signup_started",
      "signup_completed",
      "onboarding_started",
      "onboarding_completed",
      "onboarding_resume_upload",
      "apply_started",
      "apply_completed",
    ],
    trackFunnelEvent: vi.fn(),
    /** Consent granted by default. A test that exercises the gate sets this to false. */
    hasAnalyticsConsent: vi.fn(() => true),
  };
}
