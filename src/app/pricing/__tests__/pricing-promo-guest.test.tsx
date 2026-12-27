// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Live walk, 18 Dec 2026, signed out at 1440 on /pricing:
 *   - an invalid code (ZZZ999) + Apply navigated to /login with no word, and the code was still in the field on return;
 *   - an empty Apply did nothing at all;
 *   - the field repopulated itself from an earlier visit, so a stale code could be applied by accident.
 * A guest cannot have a code checked - the endpoint needs their session - so the page says so and offers the door
 * instead of bouncing them silently.
 */

const mockAuth = vi.hoisted(() => ({ session: null as any }));
vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: vi.fn(),
  openRazorpaySubscription: vi.fn(),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: mockAuth.session } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
  }),
}));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";

const reducedMotion = { matches: true, media: "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false };

describe("the promo Apply control for a signed-out visitor", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    mockAuth.session = null;
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("matchMedia", vi.fn(() => reducedMotion));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    process.env = { ...env };
    vi.unstubAllGlobals();
  });

  const input = () => container.querySelector<HTMLInputElement>("#promo-code")!;
  const apply = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Apply")!;
  const type = async (value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input(), value);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("tells a guest to sign in instead of bouncing them with no word", async () => {
    await type("ZZZ999");
    await act(async () => {
      apply().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const message = container.querySelector('[data-testid="pricing-promo-message"]');
    expect(message?.textContent).toContain("Sign in to apply this code");
    const door = container.querySelector<HTMLAnchorElement>('[data-testid="pricing-promo-signin"]');
    expect(door?.getAttribute("href")).toBe("/login?next=%2Fpricing");
    // The page is still the pricing page: no silent navigation away from the reader's decision to pay.
    expect(container.querySelector("#promo-code")).toBeTruthy();
  });

  it("does not carry a code over from an earlier visit", async () => {
    // The old restore path read this key and put it back in the field.
    sessionStorage.setItem("cm_promo_input", "ZZZ999");
    act(() => root?.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector<HTMLInputElement>("#promo-code")!.value).toBe("");
  });

  it("cannot be pressed with nothing typed", async () => {
    expect(input().value).toBe("");
    expect(apply().disabled).toBe(true);
  });
});
