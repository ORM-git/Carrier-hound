/**
 * 25 Dec 2026: a reader who left the Razorpay sheet open past the 40% offer's expiry had the money taken and the
 * order refused. Verify answered 409 OFFER_EXPIRED after the provider had captured the payment, so the reader paid
 * the discounted amount and got nothing. The gate is deleted; this cell drives the real route with a captured
 * payment on an offer order whose offer has long lapsed and requires the fulfilment to happen.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "node:crypto";

vi.mock("@/lib/events/failedEvents", () => ({ recordFailedEvent: vi.fn(async () => ({ ok: true, status: "pending", idempotent: false })) }));
vi.mock("@/lib/db/rpcRetry", () => ({ rpcWithRetry: (fn: any) => fn() }));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: () => {} }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

import { POST } from "@/app/api/billing/razorpay/verify/route";

const SECRET = "rzp_test_verify_secret";
const ORDER_ID = "order_offer_late";
const PAYMENT_ID = "pay_offer_late";
const OFFER_ID = "11111111-1111-4111-8111-111111111111";
// Created at the discounted amount the page showed (Rs 479), and the provider captured exactly that.
const ORDER_ROW = {
  id: "po_offer",
  provider: "razorpay",
  mode: "test",
  provider_order_id: ORDER_ID,
  plan_code: "monthly",
  addon_code: null,
  amount_paise: 47900,
  currency: "INR",
  status: "created",
  promo_code_id: null,
  offer_id: OFFER_ID,
};

function client(orderRow: any, rpc: any) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u@x.test", user_metadata: {} } }, error: null }) },
    from: () => {
      const c: any = {};
      c.select = () => c; c.eq = () => c; c.neq = () => c; c.limit = () => c;
      c.maybeSingle = async () => ({ data: orderRow, error: null });
      c.then = (res: any, rej: any) => Promise.resolve({ data: [], error: null }).then(res, rej);
      return c;
    },
    rpc,
  };
}

async function run(c: any) {
  const sig = crypto.createHmac("sha256", SECRET).update(`${ORDER_ID}|${PAYMENT_ID}`).digest("hex");
  const req = new Request("http://localhost/api/billing/razorpay/verify", {
    method: "POST",
    headers: { authorization: "Bearer t", "content-type": "application/json" },
    body: JSON.stringify({ order_id: ORDER_ID, payment_id: PAYMENT_ID, razorpay_signature: sig }),
  });
  (req as any).__testDeps = {
    getSupabaseAdmin: () => c,
    fetchRazorpayPayment: async () => ({ id: PAYMENT_ID, order_id: ORDER_ID, status: "captured", amount: 47900, currency: "INR" }),
  };
  return POST(req);
}

describe("verify: an offer order paid after the offer expired is still fulfilled", () => {
  const env = { ...process.env };
  beforeEach(() => {
    Object.assign(process.env, {
      NEXT_PUBLIC_BILLING_ENABLED: "true",
      NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_k",
      RAZORPAY_KEY_SECRET: SECRET,
      NEXT_PUBLIC_SUPABASE_URL: "https://f.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "s",
    });
  });
  afterEach(() => { process.env = { ...env }; });

  it("captured at the amount shown, offer long expired: grants instead of refusing", async () => {
    // If the offer gate came back, this rpc would answer with a lapsed row and the route would return 409.
    const rpc = vi.fn(async (name: string) =>
      name === "get_pricing_offer"
        ? {
            data: [{
              id: OFFER_ID, plan_code: "monthly", percent: 40,
              issued_at: "2026-12-24T00:00:00Z", expires_at: "2026-12-24T00:10:00Z",
              server_now: "2026-12-25T03:00:00Z", expired: true, consumed: false,
            }],
            error: null,
          }
        : { data: { success: true }, error: null }
    );
    const res = await run(client({ ...ORDER_ROW }, rpc));
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.success).toBe(true);
    expect(rpc.mock.calls.map((c) => c[0])).toContain("fulfil_payment_order");
    expect(rpc.mock.calls.map((c) => c[0])).not.toContain("get_pricing_offer");
  });

  it("the provider's captured amount still has to match the order, offer or not", async () => {
    // Deleting the age gate must not weaken the money check: a capture for a different amount is refused.
    const rpc = vi.fn(async () => ({ data: { success: true }, error: null }));
    const sig = crypto.createHmac("sha256", SECRET).update(`${ORDER_ID}|${PAYMENT_ID}`).digest("hex");
    const req = new Request("http://localhost/api/billing/razorpay/verify", {
      method: "POST",
      headers: { authorization: "Bearer t", "content-type": "application/json" },
      body: JSON.stringify({ order_id: ORDER_ID, payment_id: PAYMENT_ID, razorpay_signature: sig }),
    });
    (req as any).__testDeps = {
      getSupabaseAdmin: () => client({ ...ORDER_ROW }, rpc),
      fetchRazorpayPayment: async () => ({ id: PAYMENT_ID, order_id: ORDER_ID, status: "captured", amount: 79900, currency: "INR" }),
    };
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("AMOUNT_MISMATCH");
    expect(rpc.mock.calls.map((c) => c[0])).not.toContain("fulfil_payment_order");
  });
});
