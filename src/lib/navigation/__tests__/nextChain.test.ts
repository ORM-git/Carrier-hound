// The signup funnel's next chain must not nest (owner, 19 Dec 2026: three levels deep on a live walk).
import { describe, expect, it } from "vitest";
import { freshSignupHref, signupFunnelHref, withOnboardingStep, withPricingStep } from "@/lib/navigation/nextChain";

describe("the next chain composes idempotently", () => {
  it("wraps a plain destination once", () => {
    expect(withOnboardingStep("/settings")).toBe("/onboarding?next=%2Fsettings");
    expect(withPricingStep("/settings")).toBe("/pricing?next=%2Fsettings");
    // Matches setup, then payment, then the destination (owner, 27 Dec 2026: "Matches setup pehele").
    expect(signupFunnelHref("/jobs")).toBe("/onboarding?next=%2Fpricing%3Fnext%3D%252Fjobs");
  });

  it("does not add a step the destination already starts with", () => {
    // The bug: /start's Sign up button wrapped an already-onboarded destination again, so every pass through the
    // funnel added a level - /pricing?next=/onboarding?next=/onboarding?next=/jobs and so on.
    expect(withOnboardingStep("/onboarding?next=%2Fjobs")).toBe("/onboarding?next=%2Fjobs");
    expect(withPricingStep("/pricing?next=%2Fjobs")).toBe("/pricing?next=%2Fjobs");
    // An onboarding destination gets payment queued behind it, in its own `next`, and never a second setup level.
    expect(signupFunnelHref("/onboarding?next=%2Fjobs")).toBe("/onboarding?next=%2Fpricing%3Fnext%3D%252Fjobs");
    // A destination that is already pricing is not wrapped in payment a second time; setup still comes in front of
    // it, because the two steps are the order and pricing is the one that moved.
    expect(signupFunnelHref("/pricing?next=%2Fjobs")).toBe("/onboarding?next=%2Fpricing%3Fnext%3D%252Fjobs");
  });

  it("is stable under repetition, which is the property that was missing", () => {
    let href = "/jobs";
    for (let i = 0; i < 5; i += 1) href = signupFunnelHref(href);
    expect(href).toBe("/onboarding?next=%2Fpricing%3Fnext%3D%252Fjobs");
  });

  it("matches the step on the path, not on a substring of it", () => {
    // /onboarding-something is a different page and must still be wrapped.
    expect(withOnboardingStep("/onboarding-preview")).toBe("/onboarding?next=%2Fonboarding-preview");
    expect(withPricingStep("/pricing2")).toBe("/pricing?next=%2Fpricing2");
  });
});

// Row 178: a confirmed Free signup was sent to payment before it had picked a category.
describe("a fresh signup picks a category first", () => {
  const step = (next: string) => `/demo?phase=category&next=${encodeURIComponent(next)}`;

  it("continues to the feed for Jobs, a job, and a signup that named no destination", () => {
    expect(freshSignupHref("/jobs")).toBe(step("/jobs"));
    expect(freshSignupHref("/jobs?id=fx-1")).toBe(step("/jobs?id=fx-1"));
    expect(freshSignupHref("/onboarding")).toBe(step("/jobs"));
    expect(freshSignupHref("/onboarding?next=%2Fjobs")).toBe(step("/jobs"));
  });

  it("continues to setup, then payment, for any other destination, and puts setup in front of the plans too", () => {
    expect(freshSignupHref("/settings")).toBe(step("/onboarding?next=%2Fpricing%3Fnext%3D%252Fsettings"));
    // A reader who asked for the plans still sets up their matches first (owner, 27 Dec 2026), and the plans page
    // rides along as the setup screen's own `next`.
    expect(freshSignupHref("/pricing?next=%2Fjobs")).toBe("/onboarding?next=%2Fpricing%3Fnext%3D%252Fjobs");
  });
});
