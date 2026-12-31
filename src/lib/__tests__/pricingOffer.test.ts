import { describe, it, expect } from "vitest";
import { firstCheckoutRefusal, validateOfferForOrder, toOfferView, offerStatus } from "@/lib/billing/offers";
import { PLAN_DEFINITIONS } from "@/lib/billing/quota";
import { GET, POST } from "@/app/api/billing/offer/route";

const ID = "11111111-1111-4111-8111-111111111111";
const row = (o: Record<string, unknown> = {}) => ({
  id: ID, plan_code: "monthly", percent: 40, issued_at: "2026-12-04T00:00:00Z", expires_at: "2026-12-04T00:10:00Z",
  server_now: "2026-12-04T00:01:00Z", expired: false, consumed: false, ...o,
});
const admin = (r: any, err: any = null) => ({ rpc: async () => ({ data: r ? [r] : [], error: err }) });
const REG = PLAN_DEFINITIONS.monthly.price_paise; // catalog price, whatever it is
const monthly = { type: "plan", code: "monthly", amount_paise: REG };

describe("firstCheckoutRefusal: a checkout with no spin and no code", () => {
  const db = (o: { orders?: any[]; ordersErr?: any; sub?: any }) => ({
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      const answer = () => table === "payment_orders"
        ? { data: o.ordersErr ? null : (o.orders ?? []).filter((r) => r.user_id === filters.user_id && r.status === filters.status), error: o.ordersErr ?? null }
        : { data: o.sub ?? null, error: null };
      const q: any = {
        select: () => q, order: () => q, limit: () => q,
        eq: (k: string, v: unknown) => { filters[k] = v; return q; },
        maybeSingle: async () => answer(),
        then: (ok: any) => Promise.resolve(answer()).then(ok),
      };
      return q;
    },
  });
  const live = { plan_id: "weekly", status: "active", current_period_end: new Date(Date.now() + 86400000).toISOString(), provider: "razorpay", customer_id: null, subscription_id: null };

  it("refuses an account with no paid order", async () => {
    expect(await firstCheckoutRefusal(db({}), "u1")).toMatchObject({ status: 409, code: "OFFER_REQUIRED" });
    expect(await firstCheckoutRefusal(db({ orders: [{ user_id: "u1", status: "created" }, { user_id: "u2", status: "paid" }] }), "u1")).toMatchObject({ code: "OFFER_REQUIRED" });
  });
  it("lets an account with a paid order through, and one that holds a plan now", async () => {
    expect(await firstCheckoutRefusal(db({ orders: [{ user_id: "u1", status: "paid" }] }), "u1")).toBeNull();
    expect(await firstCheckoutRefusal(db({ sub: live }), "u1")).toBeNull();
    expect(await firstCheckoutRefusal(db({ sub: { ...live, current_period_end: "2026-01-01T00:00:00Z" } }), "u1")).toMatchObject({ code: "OFFER_REQUIRED" });
  });
  it("sells nothing when the orders cannot be read", async () => {
    expect(await firstCheckoutRefusal(db({ ordersErr: { message: "down" }, sub: live }), "u1")).toMatchObject({ status: 503, code: "OFFER_UNAVAILABLE" });
  });
});

describe("validateOfferForOrder", () => {
  it("accepts an active offer for the monthly plan and answers the plan price, not a second one", async () => {
    const r = await validateOfferForOrder(admin(row()), "u1", ID, monthly);
    expect(r).toEqual({ ok: true, offerId: ID, percent: 40, regularPaise: REG, amountPaise: REG });
  });
  it("accepts the same offer for weekly and quarterly too, at their plan price", async () => {
    const weekly = await validateOfferForOrder(admin(row()), "u1", ID, { type: "plan", code: "weekly", amount_paise: 29900 });
    expect(weekly).toEqual({ ok: true, offerId: ID, percent: 40, regularPaise: 29900, amountPaise: 29900 });
    const quarterly = await validateOfferForOrder(admin(row()), "u1", ID, { type: "plan", code: "quarterly", amount_paise: 107900 });
    expect(quarterly).toEqual({ ok: true, offerId: ID, percent: 40, regularPaise: 107900, amountPaise: 107900 });
  });
  it("refuses expired, used, wrong id, missing offer, wrong plan, addon, bad id, and rpc errors", async () => {
    expect(await validateOfferForOrder(admin(row({ expired: true })), "u1", ID, monthly)).toMatchObject({ ok: false, code: "OFFER_EXPIRED" });
    expect(await validateOfferForOrder(admin(row({ consumed: true })), "u1", ID, monthly)).toMatchObject({ ok: false, code: "OFFER_USED" });
    expect(await validateOfferForOrder(admin(row({ id: "22222222-2222-4222-8222-222222222222" })), "u1", ID, monthly)).toMatchObject({ ok: false, code: "OFFER_INVALID" });
    expect(await validateOfferForOrder(admin(null), "u1", ID, monthly)).toMatchObject({ ok: false, code: "OFFER_INVALID" });
    expect(await validateOfferForOrder(admin(row()), "u1", ID, { ...monthly, code: "yearly", amount_paise: 39900 })).toMatchObject({ ok: false, code: "OFFER_PLAN_MISMATCH" });
    expect(await validateOfferForOrder(admin(row()), "u1", ID, { type: "addon", code: "x", amount_paise: 5000 })).toMatchObject({ ok: false, code: "OFFER_PLAN_MISMATCH" });
    expect(await validateOfferForOrder(admin(row()), "u1", "not-an-id", monthly)).toMatchObject({ ok: false, code: "OFFER_INVALID" });
    expect(await validateOfferForOrder(admin(row()), "u1", undefined, monthly)).toMatchObject({ ok: false, code: "OFFER_INVALID" });
    expect(await validateOfferForOrder(admin(null, { message: "x" }), "u1", ID, monthly)).toMatchObject({ ok: false, code: "OFFER_UNAVAILABLE", status: 503 });
  });
  it("a stored percent outside the allowlist never prices an order", async () => {
    expect(await validateOfferForOrder(admin(row({ percent: 95 })), "u1", ID, monthly)).toMatchObject({ ok: false, code: "OFFER_INVALID" });
  });
});

describe("offer view", () => {
  it("status precedence: used beats expired; server amounts included", () => {
    expect(offerStatus({ expired: true, consumed: true })).toBe("used");
    expect(offerStatus({ expired: true, consumed: false })).toBe("expired");
    const v = toOfferView(row() as any);
    expect(v).toMatchObject({ status: "active", regularPaise: REG, discountedPaise: REG, plan: "monthly" });
    expect("percent" in v).toBe(false); // amounts only: the stored percent is never a display label
  });
});

function call(handler: typeof GET, opts: { auth?: string; user?: any; offer?: any; rpcErr?: any; allowed?: boolean; billing?: string; calls?: string[] }) {
  const req: any = new Request("https://x.test/api/billing/offer", { method: "POST", headers: opts.auth ? { Authorization: opts.auth } : {} });
  req.__testDeps = {
    env: { NEXT_PUBLIC_BILLING_ENABLED: opts.billing ?? "true" },
    getSupabaseAdmin: () => ({
      auth: { getUser: async () => (opts.user ? { data: { user: opts.user }, error: null } : { data: { user: null }, error: { message: "bad" } }) },
      rpc: async (name: string, args: any) => { opts.calls?.push(`${name}:${JSON.stringify(args)}`); return { data: opts.offer ? [opts.offer] : [], error: opts.rpcErr ?? null }; },
    }),
    checkRateLimit: async () => ({ allowed: opts.allowed ?? true, retryAfter: 5 }),
  };
  return handler(req);
}

describe("/api/billing/offer", () => {
  it("401 without a token, 401 on a bad session, 503 when billing is off", async () => {
    expect((await call(GET, {})).status).toBe(401);
    expect((await call(GET, { auth: "Bearer t" })).status).toBe(401);
    expect((await call(GET, { auth: "Bearer t", user: { id: "u1" }, billing: "false" })).status).toBe(503);
  });
  it("POST issues with the server percent and the verified user only", async () => {
    const calls: string[] = [];
    const res = await call(POST, { auth: "Bearer t", user: { id: "u1" }, offer: row(), calls });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const offer = (await res.json()).offer;
    expect(offer).toMatchObject({ id: ID, status: "active", regularPaise: REG, discountedPaise: REG });
    expect("percent" in offer).toBe(false);
    // 10 minutes: the window the owner settled on for the second time on 14 Dec ("wohi rakho").
    expect(calls).toEqual([`issue_pricing_offer:${JSON.stringify({ p_user_id: "u1", p_percent: 40, p_minutes: 10 })}`]);
  });
  it("GET never issues; no offer yet returns null", async () => {
    const calls: string[] = [];
    const res = await call(GET, { auth: "Bearer t", user: { id: "u1" }, offer: null, calls });
    expect((await res.json()).offer).toBeNull();
    expect(calls.every((c) => c.startsWith("get_pricing_offer"))).toBe(true);
  });
  it("rpc failure is 503 (table not applied yet), rate limit is 429", async () => {
    expect((await call(POST, { auth: "Bearer t", user: { id: "u1" }, rpcErr: { message: "no fn" } })).status).toBe(503);
    expect((await call(POST, { auth: "Bearer t", user: { id: "u1" }, allowed: false })).status).toBe(429);
  });
});
