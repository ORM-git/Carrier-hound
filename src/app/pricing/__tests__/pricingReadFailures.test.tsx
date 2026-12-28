// @vitest-environment jsdom
/**
 * The two billing reads on /pricing report their failures (main, 28 Dec 2026).
 *
 * Both are reader-facing: the offer read failing prints "We could not load your discount just now. Regular prices
 * apply." and the entitlement read failing prints "We couldn't check which plan you already own." Neither was counted
 * anywhere, so "does a reader arriving from a job see full price rarely or always" could not be answered from
 * analytics - only argued about. These cells pin the two captures and the status each one carries.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockCapture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => mockCapture(...a) }));
vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: vi.fn(), openRazorpaySubscription: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "u-1" }, access_token: "tok" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  }),
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";

const captured = (name: string) => mockCapture.mock.calls.filter((c) => c[0] === name).map((c) => c[1]);

describe("a billing read that fails on /pricing is counted, with its status", () => {
  let root: Root | null = null;
  let container: HTMLElement;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    mockCapture.mockClear();
    window.matchMedia = vi.fn().mockImplementation(() => ({
      matches: true, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
    })) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.unstubAllGlobals();
  });

  async function renderWith(handlers: { offer?: () => Promise<Response>; eligibility?: () => Promise<Response> }) {
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? "");
      if (url.includes("/api/billing/offer")) return handlers.offer ? handlers.offer() : new Response("{}", { status: 200 });
      if (url.includes("/api/billing/plan-eligibility")) return handlers.eligibility ? handlers.eligibility() : new Response(JSON.stringify({ currentPlan: null, plans: {} }), { status: 200 });
      return new Response("{}", { status: 200 });
    }));
    window.history.replaceState(null, "", "/pricing?next=%2Fjobs%3Fid%3Djob-42");
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  }

  it("the entitlement read's failure carries its status", async () => {
    await renderWith({ eligibility: async () => new Response(JSON.stringify({ error: "x", code: "PLAN_CHECK_UNAVAILABLE" }), { status: 503 }) });
    const seen = captured("pricing_entitlement_unavailable");
    expect(seen.length, "a failed entitlement read left no trace").toBeGreaterThan(0);
    expect(seen[0]).toMatchObject({ status: "http_503" });
  });

  it("the offer read's failure carries its status", async () => {
    await renderWith({ offer: async () => new Response(JSON.stringify({ error: "x", code: "OFFER_UNAVAILABLE" }), { status: 503 }) });
    const seen = captured("pricing_offer_unavailable");
    expect(seen.length, "a failed offer read left no trace").toBeGreaterThan(0);
    expect(seen[0]).toMatchObject({ status: "http_503" });
  });

  it("a healthy page reports neither failure", async () => {
    await renderWith({});
    expect(captured("pricing_entitlement_unavailable")).toHaveLength(0);
    expect(captured("pricing_offer_unavailable")).toHaveLength(0);
  });
});
