// @vitest-environment jsdom
/**
 * The plans page reports a card-apply arrival (main, 28 Dec 2026).
 *
 * Setup now comes before payment (`src/lib/auth/setupBeforePayment.ts`, wired at `middleware.ts:808`), so a blocked
 * card Apply lands either here or on /onboarding and the card cannot tell which. The arrival is where that fact
 * exists, so it is measured here - and only for a card tap: every other way into /pricing keeps the events it had,
 * with no extra payload.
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
    auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  }),
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";

const arrivals = () => mockCapture.mock.calls.filter((c) => c[0] === "pricing_arrived").map((c) => c[1]);

describe("a card-apply arrival at the plans page", () => {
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
    window.history.replaceState(null, "", "/");
  });

  async function renderAt(url: string) {
    window.history.replaceState(null, "", url);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }

  it("reports the tap and the job, so the split from /onboarding is measurable", async () => {
    await renderAt("/pricing?next=%2Fjobs%3Fid%3Djob-42&from=card_apply");
    const seen = arrivals();
    expect(seen.length, "a card-apply arrival left no trace on the plans page").toBe(1);
    expect(seen[0]).toMatchObject({ from: "card_apply", jobId: "job-42" });
  });

  it("says nothing for an arrival that did not come from a card", async () => {
    // Every other way in - a locked filter, the rail, a direct visit - keeps the events it already had.
    await renderAt("/pricing?next=%2Fjobs%3Fid%3Djob-42");
    expect(arrivals()).toHaveLength(0);
  });
});
