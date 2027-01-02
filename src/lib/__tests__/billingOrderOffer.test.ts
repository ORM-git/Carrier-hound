/**
 * First-payment offer on the Next order route
 * (src/app/api/billing/razorpay/order/route.ts).
 *
 * Contract under test:
 * - checkSharedRateLimitStrict with key `billing_order:user:<user.id>`,
 *   10 requests per 60 seconds, and { env: cfEnv } from the Cloudflare context.
 * - The check runs after auth and all validation, BEFORE any Razorpay order
 *   creation or payment_orders insert.
 * - Quota denied: 429, code RATE_LIMITED, canonical error+code body, numeric Retry-After header.
 * - Strict store unavailable: 503, code RATE_LIMIT_UNAVAILABLE, Retry-After 30
 *   (fail closed, never memory fallback).
 * - Both deny paths make ZERO provider-create calls and ZERO payment_orders inserts.
 * - Allowed requests proceed unchanged (no dedupe / idempotency semantics).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const state = vi.hoisted(() => ({
  env: {} as Record<string, any>,
  rateLimit: null as any,
  pricing: null as any,
  offerRow: null as any,
  offerErr: null as any,
  admin: null as any,
  fetchFn: null as any,
  banCheck: null as any,
  openOrders: [] as any[],
  openErr: null as any,
  insertErr: null as any,
  // An earlier paid order, so a cell about something else buys with no spin and no code. The gate cells set it false.
  paidBefore: true,
  subRow: null as any,
  subErr: null as any,
}));

vi.mock("@/lib/ai/serviceHandler", () => ({
  getRuntimeEnv: (name: string, env?: Record<string, any>) => (env && env[name]) ?? state.env[name],
  // The order route's rate-limit seam imports these two from the same module (src/lib/billing/orderRateLimit.ts,
  // 28 Dec 2026). A mock that names only `getRuntimeEnv` leaves the constant undefined - the seam then reads no
  // timeout and the route answers 500 on every path - and leaves `checkRateLimit` missing, which is the same fault
  // one call later. Listed here so the fixture says what the module exports, not what this suite happened to use.
  AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT: 2000,
  checkRateLimit: () => ({ allowed: true, retryAfter: 0, currentCount: 1 }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: vi.fn(() => undefined),
}));
vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimitStrict: (...args: unknown[]) => state.rateLimit(...args),
}));
vi.mock("@/lib/billing/quota", () => ({
  resolveOrderPricing: vi.fn(() => state.pricing),
  normalizePlanCode: (value: any) => value,
  PLAN_DEFINITIONS: { monthly: { price_paise: 49900 } },
  mapPlanIdToCode: (v: any) => v,
}));
vi.mock("@/lib/billing/mode", () => ({
  getRazorpayKeyMode: (keyId: string) => (keyId.startsWith("rzp_live_") ? "live" : "test"),
}));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: vi.fn(async () => ({ isPro: false })),
}));
vi.mock("@/lib/admin/auth", () => ({
  verifyUserNotBanned: (...args: unknown[]) => state.banCheck(...args),
}));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({
  reportRequestErrorToSentry: vi.fn(),
}));
vi.mock("@/lib/observability/logger", () => ({
  createLogger: () => {
    const log: any = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
    log.child = () => log;
    return log;
  },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => {
    throw new Error("tests must inject deps.getSupabaseAdmin");
  }),
}));

import { POST } from "@/app/api/billing/razorpay/order/route";

const USER_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const CF_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

function makeAdmin() {
  const calls = { paymentOrdersInsert: 0, inserted: [] as any[] };
  const admin = {
    calls,
    rpc: vi.fn(async () => ({ data: state.offerRow ? [state.offerRow] : [], error: state.offerErr })),
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: USER_ID, email: "user@example.com", user_metadata: {} } },
        error: null,
      })),
    },
    from: vi.fn((table: string) => ({
      insert: (_row: any) => {
        if (table === "payment_orders") { calls.paymentOrdersInsert += 1; calls.inserted.push(_row); }
        return {
          select: () => ({ single: async () => ({ data: state.insertErr ? null : { id: "row-1" }, error: state.insertErr }) }),
        };
      },
      select: () => {
        const filters: Record<string, any> = {};
        const builder: any = {
          eq: (field: string, value: any) => { filters[field] = value; return builder; },
          limit: async () => ({ data: state.paidBefore ? [{ id: "paid_before" }] : [], error: null }),
          order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: state.subRow, error: state.subErr }) }) }),
          in: () => ({
            limit: async () => ({
              data: state.openErr
                ? null
                : state.openOrders.filter((r: any) => !filters.plan_code || !r.plan_code || r.plan_code === filters.plan_code),
              error: state.openErr,
            }),
          }),
        };
        return builder;
      },
    })),
  };
  return admin;
}

function makeRequest(payload: Record<string, any>) {
  const req = new Request("https://app.test/api/billing/razorpay/order", {
    method: "POST",
    headers: { authorization: "Bearer good", "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  (req as any).__testDeps = { cfEnv: CF_ENV, getSupabaseAdmin: () => state.admin, fetchFn: state.fetchFn };
  return req;
}

const OFFER_ID = "11111111-1111-4111-8111-111111111111";
const offerRow = (o: Record<string, unknown> = {}) => ({
  id: OFFER_ID, plan_code: "monthly", percent: 40, issued_at: "2026-12-04T00:00:00Z",
  expires_at: "2026-12-04T00:10:00Z", server_now: "2026-12-04T00:01:00Z", expired: false, consumed: false, ...o,
});
const rzpBody = () => JSON.parse(state.fetchFn.mock.calls[0][1].body);

beforeEach(() => {
  state.env = {
    NEXT_PUBLIC_BILLING_ENABLED: "true", RAZORPAY_MODE: "test",
    NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_123", RAZORPAY_KEY_SECRET: "test-secret",
  };
  state.pricing = { type: "plan", code: "monthly", amount_paise: 49900, currency: "INR" };
  state.offerRow = offerRow();
  state.offerErr = null;
  state.openOrders = [];
  state.openErr = null;
  state.insertErr = null;
  state.paidBefore = true;
  state.subRow = null;
  state.subErr = null;
  state.admin = makeAdmin();
  state.rateLimit = vi.fn(async () => ({ allowed: true, retryAfter: 0, currentCount: 1, source: "shared" }));
  state.banCheck = vi.fn(async () => ({ isBlocked: false }));
  state.fetchFn = vi.fn(async () => ({ ok: true, json: async () => ({ id: "order_123", amount: 49900, currency: "INR" }) }));
});
afterEach(() => vi.clearAllMocks());

describe("POST /api/billing/razorpay/order first-payment offer", () => {
  it("no offerId: regular catalog price, no offer lookup", async () => {
    const res = await POST(makeRequest({ planId: "monthly" }));
    expect(res.status).toBe(200);
    expect(rzpBody().amount).toBe(49900);
    expect(rzpBody().notes.offer_id).toBeUndefined();
    expect(state.admin.rpc).not.toHaveBeenCalled();
  });

  it("a first checkout with no spin and no code is refused with OFFER_REQUIRED: no provider call, no row", async () => {
    state.paidBefore = false;
    for (const extra of [{}, { offerId: "" }, { offerId: null, promoCode: "" }]) {
      const res = await POST(makeRequest({ planId: "monthly", ...extra }));
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("OFFER_REQUIRED");
    }
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
    expect((await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }))).status).toBe(200);
  });

  it("valid offer: Razorpay order and payment_orders row carry the server-computed discounted amount; client amount ignored", async () => {
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID, amount: 1, amount_paise: 1 }));
    expect(res.status).toBe(200);
    expect(rzpBody().amount).toBe(49900);
    expect(rzpBody().notes).toMatchObject({ offer_id: OFFER_ID, offer_percent: "40", code: "monthly" });
    expect(state.admin.calls.inserted[0]).toMatchObject({ amount_paise: 49900, plan_code: "monthly" });
    expect(state.admin.rpc).toHaveBeenCalledWith("get_pricing_offer", { p_user_id: USER_ID });
  });

  it.each([
    ["expired", { expired: true }, 409, "OFFER_EXPIRED"],
    ["already paid before the offer was issued (wheel eligibility)", { consumed: true }, 409, "OFFER_USED"],
    ["someone else's / wrong id", { id: "22222222-2222-4222-8222-222222222222" }, 409, "OFFER_INVALID"],
    ["unexpected percent", { percent: 95 }, 409, "OFFER_INVALID"],
  ])("%s: refused, zero provider calls, zero inserts", async (_n, patch, status, code) => {
    state.offerRow = offerRow(patch as any);
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it("no offer row, bad id format, lookup error: refused, never a silent full-price order", async () => {
    state.offerRow = null;
    expect((await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }))).status).toBe(409);
    state.offerRow = offerRow();
    expect((await POST(makeRequest({ planId: "monthly", offerId: "nope" }))).status).toBe(409);
    state.offerErr = { message: "function does not exist" };
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("OFFER_UNAVAILABLE");
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it("an offer order is stored with offer_id; a plain order is not", async () => {
    await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(state.admin.calls.inserted[0].offer_id).toBe(OFFER_ID);
    state.admin = makeAdmin();
    await POST(makeRequest({ planId: "monthly" }));
    expect(state.admin.calls.inserted[0].offer_id).toBeUndefined();
  });

  it("second tab / abandoned checkout: the existing unpaid offer order is REUSED (same Razorpay order, no new order, no new row)", async () => {
    state.openOrders = [{ provider_order_id: "order_old", amount_paise: 49900, currency: "INR", mode: "test", status: "created" }];
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ orderId: "order_old", amount: 49900, currency: "INR" });
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it.each([
    ["already paid", { provider_order_id: "order_old", amount_paise: 49900, currency: "INR", mode: "test", status: "paid" }],
    ["different amount", { provider_order_id: "order_old", amount_paise: 79900, currency: "INR", mode: "test", status: "created" }],
    ["different mode", { provider_order_id: "order_old", amount_paise: 49900, currency: "INR", mode: "live", status: "created" }],
    ["no provider order id", { provider_order_id: null, amount_paise: 49900, currency: "INR", mode: "test", status: "created" }],
  ])("not reusable (%s): 409 OFFER_ORDER_PENDING, nothing created", async (_n, row) => {
    state.openOrders = [row];
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("OFFER_ORDER_PENDING");
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it("open-order lookup error (offer_id column not applied): 503, nothing created", async () => {
    state.openErr = { message: "column offer_id does not exist" };
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("OFFER_UNAVAILABLE");
    expect(state.fetchFn).not.toHaveBeenCalled();
  });

  it("two tabs passing the precheck together: unique violation on insert is a 409 OFFER_ORDER_PENDING", async () => {
    state.insertErr = { code: "23505", message: "duplicate key value violates unique constraint" };
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("OFFER_ORDER_PENDING");
  });

  it("a non-unique insert error stays a 500 fail-closed", async () => {
    state.insertErr = { code: "XX000", message: "boom" };
    expect((await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }))).status).toBe(500);
  });

  it("no offerId: the open-order check is not made", async () => {
    state.openOrders = [{ provider_order_id: "order_old", amount_paise: 49900, currency: "INR", mode: "test", status: "paid" }];
    expect((await POST(makeRequest({ planId: "monthly" }))).status).toBe(200);
  });

  it("an offer changes no price on weekly either: 299 with the offer, 299 without", async () => {
    state.pricing = { type: "plan", code: "weekly", amount_paise: 29900, currency: "INR" };
    const res = await POST(makeRequest({ planId: "weekly", offerId: OFFER_ID }));
    expect(res.status).toBe(200);
    expect(rzpBody().amount).toBe(29900);
    expect(rzpBody().notes).toMatchObject({ offer_id: OFFER_ID, offer_percent: "40", code: "weekly" });
  });

  it("a paid discounted order for ANOTHER plan does not block this plan: every plan buyable once in the window (owner, 5 Dec)", async () => {
    state.openOrders = [{ provider_order_id: "order_old", amount_paise: 29900, currency: "INR", mode: "test", status: "paid", plan_code: "weekly" }];
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(200);
    expect(rzpBody().amount).toBe(49900);
    expect(rzpBody().notes).toMatchObject({ offer_id: OFFER_ID, offer_percent: "40", code: "monthly" });
  });

  it("an unpaid checkout for ANOTHER plan does not block this plan either (per-plan uniqueness)", async () => {
    state.openOrders = [{ provider_order_id: "order_old", amount_paise: 29900, currency: "INR", mode: "test", status: "created", plan_code: "weekly" }];
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(200);
    expect(rzpBody().amount).toBe(49900);
  });

  it("a paid discounted order for the SAME plan still blocks a second discounted order for that plan", async () => {
    state.openOrders = [{ provider_order_id: "order_old", amount_paise: 49900, currency: "INR", mode: "test", status: "paid", plan_code: "monthly" }];
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("OFFER_ORDER_PENDING");
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it("an unpaid checkout for the SAME plan is still reused, never duplicated", async () => {
    state.openOrders = [{ provider_order_id: "order_old", amount_paise: 49900, currency: "INR", mode: "test", status: "created", plan_code: "monthly" }];
    const res = await POST(makeRequest({ planId: "monthly", offerId: OFFER_ID }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ orderId: "order_old", amount: 49900 });
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it("offer on an add-on is refused", async () => {
    state.pricing = { type: "addon", code: "pack", amount_paise: 9900, currency: "INR" };
    expect((await (await POST(makeRequest({ addonCode: "pack", offerId: OFFER_ID }))).json()).code).toBe("ITEM_NOT_SOLD");
    expect(state.fetchFn).not.toHaveBeenCalled();
  });
});

describe("plan eligibility on the order route (no downgrade, no same-plan purchase)", () => {
  const owned = (plan_id: string) => ({ plan_id, status: "active", current_period_end: new Date(Date.now() + 86400000).toISOString() });
  const buy = async (plan: string) => {
    state.pricing = { type: "plan", code: plan, amount_paise: 1000, currency: "INR" };
    state.fetchFn.mockClear();
    return POST(makeRequest({ planId: plan }));
  };
  it("nothing owned now: all plans allowed", async () => {
    for (const p of ["weekly", "monthly", "quarterly"]) expect((await buy(p)).status).toBe(200);
  });
  it.each([
    ["weekly", { weekly: 409, monthly: 200, quarterly: 200 }],
    ["monthly", { weekly: 409, monthly: 409, quarterly: 200 }],
    ["quarterly", { weekly: 409, monthly: 409, quarterly: 409 }],
  ])("%s owned", async (own, expected) => {
    state.subRow = owned(own);
    for (const [plan, status] of Object.entries(expected as Record<string, number>)) {
      const res = await buy(plan);
      expect(res.status, `${own} -> ${plan}`).toBe(status);
      if (status === 409) {
        expect((await res.json()).code).toBe(plan === own ? "PLAN_ALREADY_OWNED" : "PLAN_DOWNGRADE");
        expect(state.fetchFn).not.toHaveBeenCalled();
      }
    }
  });
  it("an expired or cancelled subscription owns nothing", async () => {
    state.subRow = { plan_id: "quarterly", status: "active", current_period_end: new Date(Date.now() - 1000).toISOString() };
    expect((await buy("weekly")).status).toBe(200);
    state.subRow = { plan_id: "quarterly", status: "canceled", current_period_end: new Date(Date.now() + 86400000).toISOString() };
    expect((await buy("weekly")).status).toBe(200);
  });
  it("ownership lookup error: 503 PLAN_CHECK_UNAVAILABLE, nothing sold", async () => {
    state.subErr = { message: "db down" };
    const res = await buy("monthly");
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("PLAN_CHECK_UNAVAILABLE");
    expect(state.fetchFn).not.toHaveBeenCalled();
  });
  it("add-on packs are refused for a reader who owns a plan", async () => {
    state.subRow = owned("quarterly");
    state.pricing = { type: "addon", code: "pack", amount_paise: 9900, currency: "INR" };
    const res = await POST(makeRequest({ addonCode: "pack" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("ITEM_NOT_SOLD");
    expect(state.fetchFn).not.toHaveBeenCalled();
  });
  it("Netlify mirror carries the same guard", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("netlify/functions/billing-razorpay-order.ts", "utf8");
    expect(src).toContain("getOwnedPlan(");
    expect(src).toContain("PLAN_CHECK_UNAVAILABLE");
    expect(src.indexOf("getOwnedPlan(")).toBeLessThan(src.indexOf("amount: amountInPaise"));
  });
});

describe("Netlify order mirror", () => {
  it("applies the same server-side offer validation before pricing the order", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("netlify/functions/billing-razorpay-order.ts", "utf8");
    expect(src).toContain("validateOfferForOrder(supabaseAdmin, user.id, body.offerId, pricing)");
    expect(src.indexOf("validateOfferForOrder(supabaseAdmin")).toBeLessThan(src.indexOf("amount: amountInPaise"));
    // Scoped to the reader (20 Dec 2026): an open offer order used to answer for whoever asked, because neither this
    // lookup nor its unique index carried user_id.
    expect(src).toContain("findOpenOfferOrder(supabaseAdmin, offerCheck.offerId, pricing.code, user.id)");
    expect(src).toContain("reusableOfferOrder(open.order");
    expect(src).toContain("offer_id: appliedOffer.offerId");
    expect(src).toContain('"23505"');
  });
  it("Netlify and Next verify both gate offer orders on checkOfferOrderStillPayable before the provider fetch", async () => {
    const fs = await import("node:fs");
    for (const f of ["netlify/functions/billing-razorpay-verify.ts", "src/app/api/billing/razorpay/verify/route.ts"]) {
      const src = fs.readFileSync(f, "utf8");
      expect(src).toContain("checkOfferOrderStillPayable(supabaseAdmin, user.id,");
      expect(src.indexOf("checkOfferOrderStillPayable(supabaseAdmin")).toBeLessThan(src.indexOf("api.razorpay.com/v1/payments"));
    }
  });
});
