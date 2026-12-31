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
// A signed-out render is a different path: no session, so no offer read at all.
const mockSignedOut = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => mockCapture(...a) }));
vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: vi.fn(), openRazorpaySubscription: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: mockSignedOut.value ? null : { user: { id: "u-1" }, access_token: "tok" } } }),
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

  async function renderWith(
    handlers: { offer?: () => Promise<Response>; eligibility?: () => Promise<Response> },
    waitMs = 30
  ) {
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
    await act(async () => { await new Promise((r) => setTimeout(r, waitMs)); });
  }

  it("the entitlement read's failure carries its status", async () => {
    await renderWith({ eligibility: async () => new Response(JSON.stringify({ error: "x", code: "PLAN_CHECK_UNAVAILABLE" }), { status: 503 }) });
    const seen = captured("pricing_entitlement_unavailable");
    expect(seen.length, "a failed entitlement read left no trace").toBeGreaterThan(0);
    expect(seen[0]).toMatchObject({ status: "http_503" });
  });

  it("the offer read's failure carries its status", async () => {
    // 29 Dec 2026: the read retries at 300ms then 900ms, so a single attempt's 30ms is no longer long enough for the
    // failure to have been decided. The claim is unchanged - the capture carries http_503 - only the wait moved.
    await renderWith({ offer: async () => new Response(JSON.stringify({ error: "x", code: "OFFER_UNAVAILABLE" }), { status: 503 }) }, 1400);
    const seen = captured("pricing_offer_unavailable");
    expect(seen.length, "a failed offer read left no trace").toBeGreaterThan(0);
    expect(seen[0]).toMatchObject({ status: "http_503" });
  });

  // -------------------------------------------------------------------------------------------------------------------
  // SPEC 27: one transient failure is not the page's answer (29 Dec 2026).
  //
  // The read used to be a single fetch whose first non-OK answer was terminal for the whole page load. These cells pin
  // the retry: what the reader sees, and how many requests it took to get there. None of them assert on a copy string
  // constant; they read the page.
  // -------------------------------------------------------------------------------------------------------------------

  const STRIP_COPY = "We could not load your discount just now. Reload the page to try again.";
  const text = () => document.body.textContent || "";

  it("a first read that fails and a second that answers shows no strip and the live offer", async () => {
    let calls = 0;
    await renderWith(
      {
        offer: async () => {
          calls += 1;
          if (calls === 1) return new Response(JSON.stringify({ error: "x", code: "OFFER_UNAVAILABLE" }), { status: 503 });
          return new Response(
            JSON.stringify({ offer: { status: "active", discountedPaise: 47940, regularPaise: 79900, id: "o-1" } }),
            { status: 200 }
          );
        },
      },
      800
    );
    expect(calls, "the read was not retried").toBe(2);
    expect(captured("pricing_offer_unavailable"), "a recovered read still reported a failure").toHaveLength(0);
    expect(text()).not.toContain(STRIP_COPY);
    expect(text(), "the live offer's own bar did not render").toContain("%");
  });

  it("a throw is retried like a 503", async () => {
    let calls = 0;
    await renderWith(
      {
        offer: async () => {
          calls += 1;
          if (calls === 1) throw new Error("network");
          return new Response(
            JSON.stringify({ offer: { status: "active", discountedPaise: 47940, regularPaise: 79900, id: "o-1" } }),
            { status: 200 }
          );
        },
      },
      800
    );
    expect(calls, "a thrown fetch was not retried").toBe(2);
    expect(captured("pricing_offer_unavailable")).toHaveLength(0);
    expect(text()).not.toContain(STRIP_COPY);
  });

  it("the strip appears only after the last attempt, with the last status", async () => {
    let calls = 0;
    await renderWith(
      {
        offer: async () => {
          calls += 1;
          return new Response(JSON.stringify({ error: "x", code: "OFFER_UNAVAILABLE" }), { status: 503 });
        },
      },
      1400
    );
    expect(calls, "three attempts were not made").toBe(3);
    const seen = captured("pricing_offer_unavailable");
    expect(seen, "the failure was reported more than once for one page load").toHaveLength(1);
    expect(seen[0]).toMatchObject({ status: "http_503" });
    expect(text(), "the reader was not told").toContain(STRIP_COPY);
  });

  it("an answer is never retried", async () => {
    let calls = 0;
    await renderWith(
      {
        offer: async () => {
          calls += 1;
          return new Response(JSON.stringify({ offer: { status: "used" } }), { status: 200 });
        },
      },
      1400
    );
    expect(calls, "an answer was retried").toBe(1);
    expect(captured("pricing_offer_unavailable"), "an answer was reported as a failure").toHaveLength(0);
    // A spent offer means a paid account: it sees the price it pays, struck list price included.
    expect(document.querySelector('[data-plan-card="monthly"] s')?.textContent).toBe("₹799");
  });

  it("a 429 with Retry-After: 30 does not hold the page for 30 seconds", async () => {
    let calls = 0;
    const callTimes: number[] = [];
    await renderWith(
      {
        offer: async () => {
          calls += 1;
          callTimes.push(Date.now());
          if (calls === 1) {
            return new Response(JSON.stringify({ error: "x", code: "RATE_LIMITED" }), {
              status: 429,
              headers: { "Retry-After": "30" },
            });
          }
          return new Response(JSON.stringify({ error: "x", code: "OFFER_UNAVAILABLE" }), { status: 503 });
        },
      },
      3400
    );
    expect(calls).toBe(3);
    const gap = callTimes[1] - callTimes[0];
    // The cap is 2000ms. Uncapped, this gap would be 30,000ms and the strip would arrive long after the reader left.
    expect(gap, `the second attempt waited ${gap}ms, so Retry-After was honoured uncapped`).toBeLessThan(2500);
    expect(gap, "the second attempt came before the cap allowed").toBeGreaterThanOrEqual(1900);
    expect(text()).toContain(STRIP_COPY);
  });

  it("a signed-out reader makes no request at all", async () => {
    mockSignedOut.value = true;
    let calls = 0;
    try {
      await renderWith(
        {
          offer: async () => {
            calls += 1;
            return new Response("{}", { status: 200 });
          },
        },
        200
      );
    } finally {
      mockSignedOut.value = false;
    }
    expect(calls, "a signed-out page asked for an offer it cannot use").toBe(0);
  });

  it("a healthy page reports neither failure", async () => {
    await renderWith({});
    expect(captured("pricing_entitlement_unavailable")).toHaveLength(0);
    expect(captured("pricing_offer_unavailable")).toHaveLength(0);
  });
});
