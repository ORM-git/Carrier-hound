// The signup funnel's next chain must not nest (owner, 19 Dec 2026: three levels deep on a live walk).
import { describe, expect, it } from "vitest";
import { signupFunnelHref, withOnboardingStep, withPricingStep } from "@/lib/navigation/nextChain";

describe("the next chain composes idempotently", () => {
  it("wraps a plain destination once", () => {
    expect(withOnboardingStep("/settings")).toBe("/onboarding?next=%2Fsettings");
    expect(withPricingStep("/settings")).toBe("/pricing?next=%2Fsettings");
    expect(signupFunnelHref("/jobs")).toBe("/pricing?next=%2Fonboarding%3Fnext%3D%252Fjobs");
  });

  it("does not add a step the destination already starts with", () => {
    // The bug: /start's Sign up button wrapped an already-onboarded destination again, so every pass through the
    // funnel added a level - /pricing?next=/onboarding?next=/onboarding?next=/jobs and so on.
    expect(withOnboardingStep("/onboarding?next=%2Fjobs")).toBe("/onboarding?next=%2Fjobs");
    expect(withPricingStep("/pricing?next=%2Fjobs")).toBe("/pricing?next=%2Fjobs");
    // An onboarding destination is wrapped in payment - payment comes first in the funnel - but not in a second
    // onboarding level.
    expect(signupFunnelHref("/onboarding?next=%2Fjobs")).toBe("/pricing?next=%2Fonboarding%3Fnext%3D%252Fjobs");
    // A destination that is already pricing is left alone: that reader is on their way to pay, and wrapping payment
    // inside onboarding inside payment is the nesting this file exists to stop.
    expect(signupFunnelHref("/pricing?next=%2Fjobs")).toBe("/pricing?next=%2Fjobs");
  });

  it("is stable under repetition, which is the property that was missing", () => {
    let href = "/jobs";
    for (let i = 0; i < 5; i += 1) href = signupFunnelHref(href);
    expect(href).toBe("/pricing?next=%2Fonboarding%3Fnext%3D%252Fjobs");
  });

  it("matches the step on the path, not on a substring of it", () => {
    // /onboarding-something is a different page and must still be wrapped.
    expect(withOnboardingStep("/onboarding-preview")).toBe("/onboarding?next=%2Fonboarding-preview");
    expect(withPricingStep("/pricing2")).toBe("/pricing?next=%2Fpricing2");
  });
});
