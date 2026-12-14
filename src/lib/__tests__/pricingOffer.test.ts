import { describe, it, expect } from "vitest";
import { discountedPaise, validateOfferForOrder, toOfferView, offerStatus, OFFER_FIRST_PAYMENT_PAISE } from "@/lib/billing/offers";
import { PLAN_DEFINITIONS } from "@/lib/billing/quota";
import { GET, POST } from "@/app/api/billing/offer/route";

const ID = "11111111-1111-4111-8111-111111111111";
const row = (o: Record<string, unknown> = {}) => ({
  id: ID, plan_code: "monthly", percent: 40, issued_at: "2026-12-04T00:00:00Z", expires_at: "2026-12-04T00:10:00Z",
  server_now: "2026-12-04T00:01:00Z", expired: false, consumed: false, ...o,
});
const admin = (r: any, err: any = null) => ({ rpc: async () => ({ data: r ? [r] : [], error: err }) });
const REG = PLAN_DEFINITIONS.monthly.price_paise; // catalog price, whatever it is
const OFF = discountedPaise(REG, 40); // derived: round(799 x 0.6) = 479 (owner, 5 Dec)
const monthly = { type: "plan", code: "monthly", amount_paise: REG };

describe("discountedPaise", () => {
  it("whole-rupee rounding (no pinned amount): 499 at 40% is 299, 799 at 40% is 479", () => {
    expect(discountedPaise(49900, 40, null)).toBe(29900);
    expect(discountedPaise(79900, 40, null)).toBe(47900);
    expect(discountedPaise(49900, 10, null)).toBe(44900);
  });
  it("no pinned amount (owner, 5 Dec): the 40% is derived per plan - 799 -> 479, 499 -> 299, 1799 -> 1079", () => {
    expect(OFFER_FIRST_PAYMENT_PAISE).toBeNull();
    expect(discountedPaise(79900, 40)).toBe(47900);
    expect(discountedPaise(49900, 40)).toBe(29900);
    expect(discountedPaise(179900, 40)).toBe(107900);
    expect(OFF).toBe(47900);
  });
  it("a pinned first-payment amount wins, and must be below the regular price", () => {
    expect(discountedPaise(79900, 40, 47900)).toBe(47900);
    expect(discountedPaise(79900, 40, 49900)).toBe(49900);
    expect(() => discountedPaise(79900, 40, 79900)).toThrow();
    expect(() => discountedPaise(79900, 40, 50)).toThrow();
  });
  it("rejects percents outside the allowlist and bad prices", () => {
    expect(() => discountedPaise(79900, 99, null)).toThrow();
    expect(() => discountedPaise(79900, 0, null)).toThrow();
    expect(() => discountedPaise(0, 40, null)).toThrow();
    expect(() => discountedPaise(79.5, 40, null)).toThrow();
    expect(() => discountedPaise(49900, 40, 49900)).toThrow(); // pinned amount not below the regular price
  });
});

describe("validateOfferForOrder", () => {
  it("accepts an active offer for the monthly plan and prices it server side", async () => {
    const r = await validateOfferForOrder(admin(row()), "u1", ID, monthly);
    expect(r).toEqual({ ok: true, offerId: ID, percent: 40, regularPaise: REG, amountPaise: OFF });
  });
  it("accepts the same offer for the weekly and quarterly first period too (owner, 5 Dec)", async () => {
    const weekly = await validateOfferForOrder(admin(row()), "u1", ID, { type: "plan", code: "weekly", amount_paise: 49900 });
    expect(weekly).toEqual({ ok: true, offerId: ID, percent: 40, regularPaise: 49900, amountPaise: 29900 });
    const quarterly = await validateOfferForOrder(admin(row()), "u1", ID, { type: "plan", code: "quarterly", amount_paise: 179900 });
    expect(quarterly).toEqual({ ok: true, offerId: ID, percent: 40, regularPaise: 179900, amountPaise: 107900 });
  });
  it("refuses used, wrong id, missing offer, wrong plan, addon, bad id, and rpc errors", async () => {
    // A lapsed expires_at is NOT a refusal any more: the offer has no time limit (owner, 14 Dec 2026).
    expect(await validateOfferForOrder(admin(row({ expired: true })), "u1", ID, monthly)).toMatchObject({ ok: true, percent: 40 });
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
  it("status: used is the only end, and a lapsed clock stays active; server amounts included", () => {
    expect(offerStatus({ consumed: true })).toBe("used");
    expect(offerStatus({ consumed: false })).toBe("active");
    const v = toOfferView(row() as any);
    expect(v).toMatchObject({ status: "active", regularPaise: REG, discountedPaise: OFF, plan: "monthly" });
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
    expect(offer).toMatchObject({ id: ID, status: "active", regularPaise: REG, discountedPaise: OFF });
    expect("percent" in offer).toBe(false);
    // 1440 minutes is the duration the DB function is handed. It is not a validity rule: the offer itself has
    // no time limit (owner, 14 Dec 2026).
    expect(calls).toEqual([`issue_pricing_offer:${JSON.stringify({ p_user_id: "u1", p_percent: 40, p_minutes: 1440 })}`]);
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
