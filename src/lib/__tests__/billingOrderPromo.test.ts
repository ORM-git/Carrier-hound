/**
 * Typed promo code on the Next order route (migration 20261207c). Copy of the offer test harness.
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
  promoRows: [] as any[],
  orders: [] as any[],
  promoErr: null as any,
  ordersErr: null as any,
  offerErr: null as any,
  admin: null as any,
  fetchFn: null as any,
  banCheck: null as any,
  openOrders: [] as any[],
  openErr: null as any,
  insertErr: null as any,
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
    rpc: vi.fn(async () => ({ data: state.offerRow ? [state.offerRow] : [], error: null })),
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: USER_ID, email: "user@example.com", user_metadata: {} } }, error: null })) },
    from: vi.fn((table: string) => {
      const eqs: Record<string, any> = {};
      const ins: Record<string, any[]> = {};
      let head = false;
      const rows = (): any[] => {
        if (table === "promo_codes") return state.promoRows.filter((r) => Object.entries(eqs).every(([k, v]) => r[k] === v));
        if (table === "payment_orders") {
          return state.orders.filter((r) => Object.entries(eqs).every(([k, v]) => r[k] === v) && Object.entries(ins).every(([k, v]) => v.includes(r[k])));
        }
        return [];
      };
      const err = () => (table === "promo_codes" ? state.promoErr : table === "payment_orders" ? state.ordersErr : null);
      const builder: any = {
        insert: (row: any) => {
          if (table === "payment_orders") { calls.paymentOrdersInsert += 1; calls.inserted.push(row); }
          return { select: () => ({ single: async () => ({ data: state.insertErr ? null : { id: "row-1" }, error: state.insertErr }) }) };
        },
        select: (_c?: string, opts?: any) => { head = Boolean(opts?.head); return builder; },
        eq: (f: string, v: any) => { eqs[f] = v; return builder; },
        in: (f: string, v: any[]) => { ins[f] = v; return builder; },
        order: () => builder,
        limit: () => builder,
        maybeSingle: async () => ({ data: err() ? null : rows()[0] ?? null, error: err() }),
        then: (res: any, rej: any) => Promise.resolve(head ? { data: null, count: err() ? null : rows().length, error: err() } : { data: err() ? null : rows(), error: err() }).then(res, rej),
      };
      return builder;
    }),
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

const PROMO_ID = "33333333-3333-4333-8333-333333333333";
const promo = (o: Record<string, unknown> = {}) => ({ id: PROMO_ID, code: "CM-TESTCODE", percent: 40, active: true, max_redemptions: null, ...o });
const rzpBody = () => JSON.parse(state.fetchFn.mock.calls[0][1].body);
const ORDER_BASE = { user_id: USER_ID, promo_code_id: PROMO_ID, plan_code: "monthly", amount_paise: 49900, currency: "INR", mode: "test", provider_order_id: "order_old", status: "created" };

beforeEach(() => {
  state.env = {
    NEXT_PUBLIC_BILLING_ENABLED: "true", RAZORPAY_MODE: "test",
    NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_123", RAZORPAY_KEY_SECRET: "test-secret",
  };
  state.pricing = { type: "plan", code: "monthly", amount_paise: 49900, currency: "INR" };
  state.offerRow = null;
  state.promoRows = [promo()];
  state.orders = [];
  state.promoErr = null;
  state.ordersErr = null;
  state.insertErr = null;
  state.admin = makeAdmin();
  state.rateLimit = vi.fn(async () => ({ allowed: true, retryAfter: 0, currentCount: 1, source: "shared" }));
  state.banCheck = vi.fn(async () => ({ isBlocked: false }));
  state.fetchFn = vi.fn(async () => ({ ok: true, json: async () => ({ id: "order_123", amount: 29900, currency: "INR" }) }));
});
afterEach(() => vi.clearAllMocks());

const ok = (r: Response) => r.status === 200;

describe("POST /api/billing/razorpay/order typed promo code", () => {
  it("no promoCode: the plan price for an account that has paid before, no promo lookup", async () => {
    state.orders = [{ ...ORDER_BASE, promo_code_id: null, status: "paid" }];
    const res = await POST(makeRequest({ planId: "monthly" }));
    expect(ok(res)).toBe(true);
    expect(rzpBody().amount).toBe(49900);
    expect(state.admin.calls.inserted[0].promo_code_id).toBeUndefined();
  });

  it("valid code (any case, spaces): the plan price is charged, client amount ignored, order stores promo_code_id", async () => {
    const res = await POST(makeRequest({ planId: "monthly", promoCode: " cm-testcode ", amount: 1, amount_paise: 1 }));
    expect(ok(res)).toBe(true);
    expect(rzpBody().amount).toBe(49900);
    expect(rzpBody().notes).toMatchObject({ promo_code_id: PROMO_ID, promo_percent: "40", code: "monthly" });
    expect(state.admin.calls.inserted[0]).toMatchObject({ amount_paise: 49900, plan_code: "monthly", promo_code_id: PROMO_ID });
  });

  // 299 / 499 / 1,079 is the floor (owner, 31 Dec 2026): a 40% code never charges 179 / 299 / 647.
  it.each([
    ["weekly", 29900],
    ["monthly", 49900],
    ["quarterly", 107900],
  ])("charges the plan price on the %s plan", async (code, price) => {
    state.pricing = { type: "plan", code, amount_paise: price, currency: "INR" };
    const res = await POST(makeRequest({ planId: code, promoCode: "CM-TESTCODE" }));
    expect(ok(res)).toBe(true);
    expect(rzpBody().amount).toBe(price);
  });

  it.each([
    ["unknown code", () => { state.promoRows = []; }, 422, "PROMO_INVALID"],
    ["disabled code", () => { state.promoRows = [promo({ active: false })]; }, 422, "PROMO_INVALID"],
    ["malformed code", () => {}, 422, "PROMO_INVALID", "x"],
    ["user already paid before (first payment only)", () => { state.orders = [{ user_id: USER_ID, status: "paid", promo_code_id: null }]; }, 409, "PROMO_FIRST_PAYMENT_ONLY"],
    ["paid user with a fake code answers the same as with a real one", () => { state.promoRows = []; state.orders = [{ user_id: USER_ID, status: "paid", promo_code_id: null }]; }, 409, "PROMO_FIRST_PAYMENT_ONLY"],
    ["open promo order on a different code (one open promo order per user)", () => { state.promoRows = [promo(), promo({ id: "44444444-4444-4444-8444-444444444444", code: "CM-OTHER123" })]; state.orders = [{ ...ORDER_BASE, promo_code_id: "44444444-4444-4444-8444-444444444444" }]; }, 409, "PROMO_ORDER_PENDING"],
    ["code cap reached", () => { state.promoRows = [promo({ max_redemptions: 1 })]; state.orders = [{ ...ORDER_BASE, user_id: "someone-else", status: "created" }]; }, 409, "PROMO_EXHAUSTED"],
    ["promo lookup error", () => { state.promoErr = { message: "relation does not exist" }; }, 503, "PROMO_UNAVAILABLE"],
    ["orders read error", () => { state.ordersErr = { message: "boom" }; }, 503, "PROMO_UNAVAILABLE"],
  ])("%s: refused, zero provider calls, zero inserts", async (_n, setup: any, status, code, text?: string) => {
    setup();
    const res = await POST(makeRequest({ planId: "monthly", promoCode: text ?? "CM-TESTCODE" }));
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it("an add-on order is refused, with a promo code too", async () => {
    state.pricing = { type: "addon", code: "pack_a", amount_paise: 9900, currency: "INR" };
    const res = await POST(makeRequest({ addonCode: "pack_a", promoCode: "CM-TESTCODE" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("ITEM_NOT_SOLD");
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
    expect(state.fetchFn).not.toHaveBeenCalled();
  });

  it("a 100%-off code is refused with a 422 the reader can act on, before the gateway and before any order row (row 117)", async () => {
    // Razorpay cannot take a zero-amount order, so forwarding one came back as the gateway's generic checkout
    // error. The guard refuses it here with a sentence instead. Deleting the guard makes this red: the mocked
    // gateway answers 200 and an order row is written.
    state.promoRows = [promo({ percent: 100 })];
    const res = await POST(makeRequest({ planId: "monthly", promoCode: "CM-TESTCODE" }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("ZERO_AMOUNT_ORDER");
    expect(body.error).toMatch(/nothing to pay/i);
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it("a zero-amount row left open by a failed redeem is refused, never handed back as an order id Razorpay never issued", async () => {
    state.promoRows = [promo({ percent: 100 })];
    state.orders = [{ ...ORDER_BASE, amount_paise: 0, provider_order_id: "promo_leftover" }];
    const res = await POST(makeRequest({ planId: "monthly", promoCode: "CM-TESTCODE" }));
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("ZERO_AMOUNT_ORDER");
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it("a 50% code reaches the gateway at the plan price, never below it", async () => {
    state.promoRows = [promo({ percent: 50 })];
    const res = await POST(makeRequest({ planId: "monthly", promoCode: "CM-TESTCODE" }));
    expect(res.status).toBe(200);
    expect(rzpBody().amount).toBe(49900);
  });

  it("a code and the spin offer together: refused with DISCOUNT_CHOICE_REQUIRED, nothing created", async () => {
    const res = await POST(makeRequest({ planId: "monthly", promoCode: "CM-TESTCODE", offerId: "11111111-1111-4111-8111-111111111111" }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("DISCOUNT_CHOICE_REQUIRED");
    expect(state.fetchFn).not.toHaveBeenCalled();
  });

  it("same unpaid checkout again: the existing order is REUSED (no new Razorpay order, no new row)", async () => {
    state.orders = [{ ...ORDER_BASE }];
    const res = await POST(makeRequest({ planId: "monthly", promoCode: "CM-TESTCODE" }));
    expect(ok(res)).toBe(true);
    expect(await res.json()).toMatchObject({ orderId: "order_old", amount: 49900 });
    expect(state.fetchFn).not.toHaveBeenCalled();
    expect(state.admin.calls.paymentOrdersInsert).toBe(0);
  });

  it("an open order from before the floor (monthly at 299) is never handed back: 409, nothing created", async () => {
    state.orders = [{ ...ORDER_BASE, amount_paise: 29900 }];
    const res = await POST(makeRequest({ planId: "monthly", promoCode: "CM-TESTCODE" }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PROMO_ORDER_PENDING");
    expect(state.fetchFn).not.toHaveBeenCalled();
  });

  it("an open order with this code for ANOTHER plan blocks a second one (once per user)", async () => {
    state.orders = [{ ...ORDER_BASE, plan_code: "weekly", amount_paise: 17900 }];
    const res = await POST(makeRequest({ planId: "monthly", promoCode: "CM-TESTCODE" }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PROMO_ORDER_PENDING");
    expect(state.fetchFn).not.toHaveBeenCalled();
  });

  it("a paid order with this code ends eligibility", async () => {
    state.orders = [{ ...ORDER_BASE, status: "paid" }];
    const res = await POST(makeRequest({ planId: "monthly", promoCode: "CM-TESTCODE" }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PROMO_FIRST_PAYMENT_ONLY");
  });

  it("a unique-index race on insert returns PROMO_ORDER_PENDING", async () => {
    state.insertErr = { code: "23505", message: "duplicate key" };
    const res = await POST(makeRequest({ planId: "monthly", promoCode: "CM-TESTCODE" }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PROMO_ORDER_PENDING");
  });
});
