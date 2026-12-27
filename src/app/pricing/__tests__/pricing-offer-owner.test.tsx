// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Live walk, 18 Dec 2026, signed in on a Pro account (Monthly), 390x844: the header said "Pro until 17 Jan 2027" and
 * the discount sheet still opened over the page - "Unlock your personal plan! Pick how you want your discount" - for a
 * reader who cannot use it on a plan they already own.
 *
 * Decision: the offer flow does not run at all for a reader who holds a plan. The discount is a first-purchase
 * incentive; the only purchase left to them is an upgrade, and nothing validates this offer against an upgrade, so
 * showing it risks the failure this file already guards elsewhere: 40% on screen, list price on the Razorpay sheet.
 * The alternative - offer the upgrade path only - would need the offer to be validated for upgrades first.
 */
const mockGetOwnedPlan = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/ownedPlan", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/billing/ownedPlan")>();
  return { ...orig, getOwnedPlan: (...a: any[]) => mockGetOwnedPlan(...a) };
});
vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: vi.fn(), openRazorpaySubscription: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    // No access_token: the guest offer flow, so this file measures the plan gate and not the server's offer read.
    auth: { getSession: async () => ({ data: { session: { user: { id: "fixture-user" } } } }) },
  }),
}));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";

const reducedMotion = { matches: true, media: "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false };

describe("the discount sheet for a reader who already holds a plan", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };

  const mount = async (owned: "monthly" | null) => {
    mockGetOwnedPlan.mockResolvedValue(
      owned ? { status: "owned", plan: owned, expiresAt: "2027-01-17T00:00:00Z" } : { status: "none", plan: null, expiresAt: null }
    );
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("matchMedia", vi.fn(() => reducedMotion));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(4000);
    });
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    document.body.style.overflow = "";
    vi.useRealTimers();
    vi.unstubAllGlobals();
    process.env = { ...env };
  });

  it("does not open for a subscriber, and leaves no clock bar behind", async () => {
    await mount("monthly");
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmBar")!.className).not.toContain("show");
    // The page's own entry into the wheel must not be offered either.
    expect(container.querySelector('[data-testid="pricing-try-luck"]')).toBeNull();
  });

  /* Row 239. The cell above stays green without openChoice's own refusal, because the flow never starts for a subscriber.
     This asks for the sheet directly, by the event that the page's "Try your luck" entry sends, so it reds on that
     refusal alone. */
  it("refuses a direct request for the sheet from a subscriber", async () => {
    await mount("monthly");
    act(() => { document.dispatchEvent(new CustomEvent("cm:try-luck")); });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
  });

  it("still opens for a reader with no plan, so the gate is the plan and not the page", async () => {
    await mount(null);
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
  });
});
