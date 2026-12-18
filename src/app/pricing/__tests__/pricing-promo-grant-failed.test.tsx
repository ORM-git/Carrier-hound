// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Owner's report, 18 Dec: BANANA100 was a valid 100% code, the redeem route wrote its order row and the grant
// was rejected by the database. The page told the reader "This promo code cannot be applied", which reads as
// "your code is wrong" when the code was right. This pins the truthful message.

const mockHandleProCheckout = vi.fn();
const mockOpenSubscription = vi.fn();
vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...a: any[]) => mockHandleProCheckout(...a),
  openRazorpaySubscription: (...a: any[]) => mockOpenSubscription(...a),
}));
const mockAuth = vi.hoisted(() => ({ session: null as any }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: mockAuth.session } }) },
    from: () => ({ select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }) }),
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

describe("pricing page: a valid promo code whose grant fails", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    mockAuth.session = { user: { id: "fixture-user" }, access_token: "fixture-token" };
    localStorage.clear();
    sessionStorage.clear();
    window.matchMedia = vi.fn().mockImplementation(() => reducedMotion) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    document.body.style.paddingTop = "";
    document.documentElement.style.removeProperty("--cm-bar-h");
    process.env = { ...env };
    vi.restoreAllMocks();
  });

  it("says the grant failed instead of saying the code cannot be applied", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/api/billing/promo/check")) {
        return new Response(JSON.stringify({ ok: true, percent: 100, plan: "monthly", regularPaise: 79900, discountedPaise: 0 }), { status: 200 });
      }
      if (url.includes("/api/billing/promo/redeem")) {
        return new Response(JSON.stringify({ error: "Your code was accepted, but unlocking Pro failed. Nothing was charged. Please try again.", code: "GRANT_FAILED" }), { status: 502 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));

    const input = container.querySelector<HTMLInputElement>("#promo-code");
    expect(input).toBeTruthy();

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input!, "BANANA100");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });

    const apply = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Apply");
    expect(apply).toBeTruthy();
    await act(async () => {
      apply!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(calls.some((u) => u.includes("/api/billing/promo/check"))).toBe(true);
    expect(calls.some((u) => u.includes("/api/billing/promo/redeem"))).toBe(true);

    const status = container.querySelector('[role="status"]');
    expect(status).toBeTruthy();
    expect(status!.textContent).toMatch(/code was accepted/i);
    expect(status!.textContent).not.toBe("This promo code cannot be applied.");
  });
});
