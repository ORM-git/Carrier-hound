// @vitest-environment node
//
// Matches setup before payment (owner, 27 Dec 2026, app chat: "Matches setup pehele"). The order of the two steps
// moved; the wording of either, the paywall itself and the guest plans page did not. These cases pin the decision and
// the two destinations it produces, which is the half a browser walk cannot show you when a read fails open.
import { describe, expect, it } from "vitest";
import {
  isPricingDestination,
  setupArrivalSearch,
  setupComesFirst,
  setupHrefForPricing,
} from "@/lib/auth/setupBeforePayment";

describe("setup comes first only in the one state it is about", () => {
  it("fires for a signed-in reader who has not finished setup and has not paid", () => {
    expect(setupComesFirst("incomplete", "unpaid")).toBe(true);
  });

  it("never asks a finished account to set up again, and never blocks a paying reader", () => {
    expect(setupComesFirst("completed", "unpaid")).toBe(false);
    expect(setupComesFirst("incomplete", "paid")).toBe(false);
  });

  it("counts a deploy whose billing cannot be read as unpaid, because the gate is about setup, not about payment", () => {
    // Not "unknown": a reader whose billing is unreadable has not paid, and walking them onto a payment page that
    // cannot work is worse than sending them through setup first. The plans page says what it needs to say afterwards.
    expect(setupComesFirst("incomplete", "unconfigured")).toBe(true);
  });

  it("fails open on a setup read that failed: a failed read is not evidence about the reader", () => {
    expect(setupComesFirst("unknown", "unpaid")).toBe(false);
    expect(setupComesFirst("incomplete", "unknown")).toBe(false);
    expect(setupComesFirst("unknown", "unknown")).toBe(false);
  });
});

describe("the plans page becomes setup's own next", () => {
  it("carries a bare plans visit", () => {
    expect(setupHrefForPricing("")).toBe("/onboarding?next=%2Fpricing");
  });

  it("carries the plans page's query, so a demo exit or a locked job survives the detour", () => {
    const href = setupHrefForPricing("?demo=1&next=%2Fjobs%3Fid%3Djob-7");
    const next = new URL(href, "http://localhost").searchParams.get("next");
    expect(next).toBe("/pricing?demo=1&next=%2Fjobs%3Fid%3Djob-7");
  });

  it("accepts a query with or without its leading ?", () => {
    // The literal is the assertion. Comparing two calls of the same function to each other asserts equality, not
    // correctness: a function that ignored its argument, or returned an empty string, passed that comparison (28 Dec).
    expect(setupHrefForPricing("next=%2Fjobs")).toBe("/onboarding?next=%2Fpricing%3Fnext%3D%252Fjobs");
    expect(setupHrefForPricing("?next=%2Fjobs")).toBe("/onboarding?next=%2Fpricing%3Fnext%3D%252Fjobs");
  });

  it("names the plans page and nothing that merely starts with it", () => {
    expect(isPricingDestination("/pricing")).toBe(true);
    expect(isPricingDestination("/pricing?next=%2Fjobs")).toBe(true);
    expect(isPricingDestination("/pricing2")).toBe(false);
    expect(isPricingDestination("/pricing-preview")).toBe(false);
  });
});

describe("the setup arrival hands the reader on to payment", () => {
  it("gives a bare setup arrival the feed as its destination behind payment", () => {
    const params = new URLSearchParams(setupArrivalSearch(""));
    expect(params.get("next")).toBe("/pricing?next=%2Fjobs");
  });

  it("keeps the reader's own destination, and every other parameter on the arrival", () => {
    const params = new URLSearchParams(setupArrivalSearch("?step=2&requireResume=1&next=%2Fsettings"));
    expect(params.get("next")).toBe("/pricing?next=%2Fsettings");
    expect(params.get("step")).toBe("2");
    expect(params.get("requireResume")).toBe("1");
  });

  it("leaves an arrival that already names the plans page alone, so the gate cannot loop", () => {
    // The caller redirects only when this string changed. An arrival the middleware rewrote once must come back
    // identical the second time, or /onboarding redirects to itself for ever.
    const arrival = "requireResume=1&next=%2Fpricing%3Fdemo%3D1";
    expect(setupArrivalSearch(`?${arrival}`)).toBe(arrival);
    const once = setupArrivalSearch("?next=%2Fjobs");
    expect(setupArrivalSearch(`?${once}`)).toBe(once);
  });
});
