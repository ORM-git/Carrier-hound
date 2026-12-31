// @vitest-environment jsdom
// The amount on the card is the amount charged (owner, 31 Dec 2026: 299 / 499 / 1,079 for every reader, and the wheel
// is a gate). This cell reads the price off the rendered card, clicks Buy, and gives what the page sends to the real
// subscription route, with Razorpay answering as it holds the three live plans.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sent = vi.hoisted(() => ({ subscription: vi.fn(async (_opts: any) => {}), order: vi.fn(async (_opts: any) => {}) }));
vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: sent.order, openRazorpaySubscription: sent.subscription }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: "u-1" }, access_token: "t" } } }) },
    from: () => { const q: any = { select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q, maybeSingle: async () => ({ data: null, error: null }), then: (ok: any) => Promise.resolve({ data: [], error: null }).then(ok) }; return q; },
  }),
}));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/billing/PricingOffer", () => ({ default: () => null }));
vi.mock("@/components/billing/UnconfirmedOrdersNotice", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/lib/billing/ownedPlan", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/ownedPlan")>()),
  getOwnedPlan: async () => ({ status: "none", plan: null, expiresAt: null }),
}));

import PricingPage from "../page";
import { POST } from "@/app/api/billing/razorpay/subscription/route";

const OFFER_ID = "8f1d6c1e-0d3a-4f2b-9c55-6a1f0e2d7b41";
const LIVE: Record<string, { period: string; interval: number; amount: number }> = {
  plan_UIVW6yxfG8Nuzd: { period: "weekly", interval: 1, amount: 29900 },
  plan_UIVW85ly6bUw3P: { period: "monthly", interval: 1, amount: 49900 },
  plan_UIVW9Gu4SJeL7p: { period: "monthly", interval: 3, amount: 107900 },
};
const PLANS = [
  ["weekly", "plan_UIVW6yxfG8Nuzd", 299],
  ["monthly", "plan_UIVW85ly6bUw3P", 499],
  ["quarterly", "plan_UIVW9Gu4SJeL7p", 1079],
] as const;

describe("the amount on the card is the amount charged", () => {
  let root: Root;
  let container: HTMLElement;
  const env = { ...process.env };
  const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };

  beforeEach(async () => {
    Object.assign(process.env, {
      NEXT_PUBLIC_BILLING_ENABLED: "true", NEXT_PUBLIC_AUTORENEW_ENABLED: "true", RAZORPAY_MODE: "test",
      NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_fixture_key_123456", RAZORPAY_KEY_SECRET: "fixture",
      RAZORPAY_AUTORENEW_PLAN_WEEKLY: PLANS[0][1], RAZORPAY_AUTORENEW_PLAN_MONTHLY: PLANS[1][1], RAZORPAY_AUTORENEW_PLAN_QUARTERLY: PLANS[2][1],
    });
    delete process.env.RAZORPAY_AUTORENEW_OFFER_ID;
    sent.subscription.mockClear();
    sent.order.mockClear();
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    await act(async () => { root.render(createElement(PricingPage)); });
    await settle();
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); process.env = { ...env }; });

  /** What the real route asks Razorpay to charge, and what it writes down, for the request the page made. */
  async function charge(body: any) {
    const orders: any[] = [];
    let createdPlan = "";
    const fetchFn = async (url: any, init: any) => {
      const id = String(url).split("/plans/")[1];
      if (id) return new Response(JSON.stringify({ id, entity: "plan", period: LIVE[id].period, interval: LIVE[id].interval, item: { amount: LIVE[id].amount, currency: "INR" } }));
      createdPlan = JSON.parse(init.body).plan_id;
      return new Response(JSON.stringify({ id: "sub_1", entity: "subscription", plan_id: createdPlan, status: "created" }));
    };
    const offer = { id: OFFER_ID, plan_code: "monthly", percent: 40, issued_at: "", expires_at: "", server_now: "", expired: false, consumed: false };
    const db = {
      auth: { getUser: async () => ({ data: { user: { id: "u-1", email: "reader@example.com" } }, error: null }) },
      rpc: async () => ({ data: offer, error: null }),
      from: () => {
        const q: any = {
          select: () => q, eq: () => q, in: () => q, is: () => q, order: () => q, limit: () => q,
          maybeSingle: async () => ({ data: null, error: null }),
          insert: async (row: any) => { orders.push(row); return { error: null }; },
          then: (ok: any) => Promise.resolve({ data: [], error: null }).then(ok),
        };
        return q;
      },
    };
    const req: any = new Request("https://app.test/api/billing/razorpay/subscription", { method: "POST", headers: { Authorization: "Bearer t" }, body: JSON.stringify(body) });
    req.__testDeps = { getSupabaseAdmin: () => db, verifyUserNotBanned: async () => ({ isBlocked: false }), fetchFn };
    const res = await POST(req);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    return { createdPlan, order: orders[0] };
  }

  it.each(PLANS.flatMap(([code, planId, rupees]) => [[code, "no spin", planId, rupees], [code, "after a spin", planId, rupees]] as const))(
    "%s, %s",
    async (code, when, planId, rupees) => {
      if (when === "after a spin") {
        await act(async () => { document.dispatchEvent(new CustomEvent("cm:offer-claimed", { detail: { offer: 40, firstMonth: rupees, regular: rupees, offerId: OFFER_ID } })); });
      }
      const card = container.querySelector(`[data-plan-card="${code}"]`)!;
      const shown = Number(card.querySelector('[data-testid="pricing-desktop-price"]')!.textContent!.match(/₹([\d,]+)/)![1].replace(",", ""));
      const box = card.querySelector<HTMLInputElement>('[data-testid="autorenew-consent-checkbox"]')!;
      const agreed = Number(box.closest("label")!.textContent!.match(/charge ₹([\d,]+)/)![1].replace(",", ""));
      expect([shown, agreed]).toEqual([rupees, rupees]);
      expect(card.querySelectorAll("s")).toHaveLength(0);

      await act(async () => box.click());
      await act(async () => card.querySelector<HTMLButtonElement>("button[data-plan-code]")!.click());
      await settle();
      expect(sent.order).not.toHaveBeenCalled();
      expect(sent.subscription).toHaveBeenCalledTimes(1);
      const { planCode, consent, offerId } = sent.subscription.mock.calls[0][0];
      expect(offerId).toBe(when === "after a spin" ? OFFER_ID : undefined);

      const { createdPlan, order } = await charge({ planCode, consent, offerId });
      expect(createdPlan).toBe(planId);
      expect(LIVE[createdPlan].amount).toBe(shown * 100);
      expect(order.amount_paise).toBe(shown * 100);
      expect(order.metadata.consent.recurring_paise).toBe(shown * 100);
    },
  );
});
