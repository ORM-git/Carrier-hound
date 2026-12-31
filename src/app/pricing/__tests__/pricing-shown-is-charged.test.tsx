// @vitest-environment jsdom
// The amount on the card is the amount charged (owner, 31 Dec 2026: 299 / 499 / 1,079 for every buyer). The three ways to
// Buy are a spin, a promo code and an earlier payment. Each cell reads the price off the rendered card, clicks Buy, and
// gives what the page sends to the real route, with Razorpay answering as it holds the three live plans.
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
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), info: vi.fn() } }));
const before = vi.hoisted(() => ({ paid: false }));
vi.mock("@/lib/billing/ownedPlan", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/ownedPlan")>()),
  getOwnedPlan: async () => ({ status: "none", plan: null, expiresAt: null, ...(before.paid ? { paidBefore: true } : {}) }),
}));

import PricingPage from "../page";
import { POST as subscribe } from "@/app/api/billing/razorpay/subscription/route";
import { POST as order } from "@/app/api/billing/razorpay/order/route";
import { POST as checkPromo } from "@/app/api/billing/promo/check/route";
import { LIST_PRICE_INR } from "@/config/plans";

const OFFER_ID = "8f1d6c1e-0d3a-4f2b-9c55-6a1f0e2d7b41";
const LIVE: Record<string, { period: string; interval: number; amount: number }> = {
  plan_UIVW6yxfG8Nuzd: { period: "weekly", interval: 1, amount: 29900 },
  plan_UIVW85ly6bUw3P: { period: "monthly", interval: 1, amount: 49900 },
  plan_UIVW9Gu4SJeL7p: { period: "monthly", interval: 3, amount: 107900 },
};
const PLANS = [
  ["weekly", "plan_UIVW6yxfG8Nuzd", 299, 499, 40],
  ["monthly", "plan_UIVW85ly6bUw3P", 499, 799, 37],
  ["quarterly", "plan_UIVW9Gu4SJeL7p", 1079, 1799, 40],
] as const;
const rupees = (text: string | null | undefined) => Number(text!.match(/₹([\d,]+)/)![1].replace(",", ""));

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
    before.paid = false;
    vi.stubGlobal("fetch", async (url: any, init: any) => String(url).includes("/promo/check") ? checkPromo(request(url, JSON.parse(init.body), db())) : new Response("{}", { status: 503 }));
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); process.env = { ...env }; });
  const mount = async () => { await act(async () => { root.render(createElement(PricingPage)); }); await settle(); };

  let orders: any[] = [];
  let promoPercent = 40;
  /** The tables the routes read: an earlier paid order when the reader has one, a live code, and a live spin. */
  function db() {
    orders = [];
    const offer = { id: OFFER_ID, plan_code: "monthly", percent: 40, issued_at: "", expires_at: "", server_now: "", expired: false, consumed: false };
    const rows: Record<string, any[]> = {
      payment_orders: before.paid ? [{ id: "old", user_id: "u-1", status: "paid" }] : [],
      promo_codes: [{ id: "p-1", code: "BANANA40", percent: promoPercent, active: true, max_redemptions: null }],
    };
    return {
      auth: { getUser: async () => ({ data: { user: { id: "u-1", email: "reader@example.com" } }, error: null }) },
      rpc: async () => ({ data: offer, error: null }),
      from: (table: string) => {
        let found = rows[table] ?? [];
        const q: any = {
          select: () => q, is: () => q, order: () => q, limit: () => q, not: () => q,
          eq: (k: string, v: unknown) => { found = found.filter((r) => r[k] === v); return q; },
          in: (k: string, v: unknown[]) => { found = found.filter((r) => v.includes(r[k])); return q; },
          maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
          insert: (row: any) => { orders.push(row); return { error: null, select: () => ({ single: async () => ({ data: { id: "row" }, error: null }) }) }; },
          then: (ok: any) => Promise.resolve({ data: found, error: null }).then(ok),
        };
        return q;
      },
    };
  }
  function request(url: any, body: any, admin: any, fetchFn?: any) {
    const req: any = new Request(new URL(url, "https://app.test"), { method: "POST", headers: { Authorization: "Bearer t" }, body: JSON.stringify(body) });
    req.__testDeps = { getSupabaseAdmin: () => admin, verifyUserNotBanned: async () => ({ isBlocked: false }), checkRateLimit: async () => ({ allowed: true }), fetchFn };
    return req;
  }

  /** What the real route asks Razorpay to charge, and what it writes down, for the request the page made. */
  async function charge(route: (r: any) => Promise<Response>, body: any) {
    const asked: any[] = [];
    const fetchFn = async (url: any, init: any) => {
      const id = String(url).split("/plans/")[1];
      if (id) return new Response(JSON.stringify({ id, entity: "plan", period: LIVE[id].period, interval: LIVE[id].interval, item: { amount: LIVE[id].amount, currency: "INR" } }));
      asked.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: "made_1", plan_id: asked[0].plan_id, status: "created" }));
    };
    const res = await route(request("/api/billing/razorpay", body, db(), fetchFn));
    return { status: res.status, answer: await res.json(), asked, order: orders[0] };
  }
  const card = (code: string) => container.querySelector(`[data-plan-card="${code}"]`)!;
  const buy = async (code: string) => { await act(async () => card(code).querySelector<HTMLButtonElement>("button[data-plan-code]")!.click()); await settle(); };
  /** The struck list price, the marker and the price on a card, all three read off the page. */
  const face = (code: string) => {
    const price = card(code).querySelector("s")!.parentElement!;
    return { list: rupees(price.querySelector("s")!.textContent), marker: Number(card(code).textContent!.match(/−(\d+)%/)![1]), price: rupees(price.querySelector("b")!.textContent), button: rupees(card(code).querySelector("button[data-plan-code]")!.textContent) };
  };

  it.each(PLANS.flatMap((p) => (["after a spin", "paid before"] as const).map((when) => [p[0], when, ...p.slice(1)] as const)))(
    "%s, %s",
    async (code, when, planId, price, list, marker) => {
      before.paid = when === "paid before";
      await mount();
      if (when === "after a spin") {
        await act(async () => { document.dispatchEvent(new CustomEvent("cm:offer-claimed", { detail: { offer: 40, firstMonth: price, regular: price, offerId: OFFER_ID } })); });
      }
      expect(face(code as string)).toEqual({ list, marker, price, button: price });
      const agreed = rupees(card(code as string).querySelector('[data-testid="autorenew-consent-sentence"]')!.textContent);
      expect(agreed).toBe(price);

      await buy(code as string);
      expect(sent.order).not.toHaveBeenCalled();
      expect(sent.subscription).toHaveBeenCalledTimes(1);
      const { planCode, consent, offerId } = sent.subscription.mock.calls[0][0];
      expect(offerId).toBe(when === "after a spin" ? OFFER_ID : undefined);

      const { status, asked, order: row } = await charge(subscribe, { planCode, consent, offerId });
      expect(status).toBe(200);
      expect(asked[0].plan_id).toBe(planId);
      expect(LIVE[asked[0].plan_id].amount).toBe((price as number) * 100);
      expect(row.amount_paise).toBe((price as number) * 100);
      expect(row.metadata.consent).toMatchObject({ recurring_paise: (price as number) * 100, version: "2026-12-autorenew-buy-press-v1" });
    },
  );

  it.each(PLANS.flatMap((p) => [40, 20, 50].map((percent) => [p[0], percent, p[2], p[3], p[4]] as const)))(
    "%s, with a %i%% promo code",
    async (code, percent, price, list, marker) => {
      promoPercent = percent;
      await mount();
      const input = container.querySelector<HTMLInputElement>("#promo-code")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "BANANA40");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(container.textContent).toContain("Code BANANA40 applied.");
      expect(face(code)).toEqual({ list, marker, price, button: price });

      await buy(code);
      expect(sent.subscription).not.toHaveBeenCalled();
      const { planCode, promoCode, offerId } = sent.order.mock.calls[0][0];
      const { status, asked, order: row } = await charge(order, { planCode, promoCode, offerId });
      expect(status).toBe(200);
      expect(asked[0].amount).toBe(price * 100);
      expect(row).toMatchObject({ amount_paise: price * 100, promo_code_id: "p-1" });
    },
  );

  it.each(PLANS)("%s, with no spin and no code: the card shows the list price and neither route sells it", async (code, _id, price, list) => {
    await mount();
    expect(LIST_PRICE_INR[code]).toBe(list);
    expect(rupees(card(code).querySelector('[data-testid="pricing-desktop-price"]')!.textContent)).toBe(list);
    expect(card(code).querySelectorAll("s")).toHaveLength(0);
    await buy(code);
    expect(sent.subscription).not.toHaveBeenCalled();
    expect(sent.order).not.toHaveBeenCalled();

    const consent = { agreed: true, version: "v", timestamp: new Date().toISOString(), recurring_paise: price * 100 };
    for (const route of [subscribe, order]) {
      const { status, answer, asked, order: row } = await charge(route, { planCode: code, consent });
      expect([status, answer.code, asked.length, row]).toEqual([409, "OFFER_REQUIRED", 0, undefined]);
    }
  });
});
