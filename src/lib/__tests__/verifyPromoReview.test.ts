/** Verify route, promo order: an earlier paid order is recorded for review but the payment is still fulfilled. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "node:crypto";

const recordFailedEvent = vi.fn(async (..._a: any[]) => ({ ok: true, status: "pending", idempotent: false }));
vi.mock("@/lib/events/failedEvents", () => ({ recordFailedEvent: (...a: any[]) => (recordFailedEvent as any)(...a) }));
vi.mock("@/lib/db/rpcRetry", () => ({ rpcWithRetry: (fn: any) => fn() }));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: () => {} }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

import { POST } from "@/app/api/billing/razorpay/verify/route";

const SECRET = "rzp_test_verify_secret";
const ORDER_ID = "order_test_abc123";
const PAYMENT_ID = "pay_test_xyz789";
const ORDER_ROW = { id: "po_1", provider: "razorpay", mode: "test", provider_order_id: ORDER_ID, plan_code: "monthly", addon_code: null, amount_paise: 47900, currency: "INR", status: "created", promo_code_id: "promo-1" };

function client(orderRow: any, earlier: any[], rpc: any) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u@x.test", user_metadata: {} } }, error: null }) },
    from: () => {
      const c: any = {};
      c.select = () => c; c.eq = () => c; c.neq = () => c; c.limit = () => c;
      c.maybeSingle = async () => ({ data: orderRow, error: null });
      c.then = (res: any, rej: any) => Promise.resolve({ data: earlier, error: null }).then(res, rej);
      return c;
    },
    rpc,
  };
}
async function run(c: any) {
  const sig = crypto.createHmac("sha256", SECRET).update(`${ORDER_ID}|${PAYMENT_ID}`).digest("hex");
  const req = new Request("http://localhost/api/billing/razorpay/verify", {
    method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" },
    body: JSON.stringify({ order_id: ORDER_ID, payment_id: PAYMENT_ID, razorpay_signature: sig }),
  });
  (req as any).__testDeps = { getSupabaseAdmin: () => c, fetchRazorpayPayment: async () => ({ id: PAYMENT_ID, order_id: ORDER_ID, status: "captured", amount: 47900, currency: "INR" }) };
  return POST(req);
}

describe("verify: promo order paid after an earlier paid order", () => {
  const env = { ...process.env };
  beforeEach(() => {
    Object.assign(process.env, { NEXT_PUBLIC_BILLING_ENABLED: "true", NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_k", RAZORPAY_KEY_SECRET: SECRET, NEXT_PUBLIC_SUPABASE_URL: "https://f.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "s" });
    recordFailedEvent.mockClear();
  });
  afterEach(() => { process.env = { ...env }; });

  it("earlier paid order: still fulfils, review event recorded", async () => {
    const rpc = vi.fn(async () => ({ data: { success: true }, error: null }));
    const res = await run(client({ ...ORDER_ROW }, [{ id: "po_0" }], rpc));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(recordFailedEvent).toHaveBeenCalledTimes(1);
    expect(recordFailedEvent.mock.calls[0][0]).toMatchObject({ source: "razorpay_verify_promo_review", payload: { order_id: ORDER_ID, promo_code_id: "promo-1" } });
  });
  it("no earlier paid order: fulfils, nothing recorded", async () => {
    const rpc = vi.fn(async () => ({ data: { success: true }, error: null }));
    expect((await run(client({ ...ORDER_ROW }, [], rpc))).status).toBe(200);
    expect(recordFailedEvent).not.toHaveBeenCalled();
  });
  it("recorder failure never changes the response", async () => {
    recordFailedEvent.mockImplementationOnce(async () => { throw new Error("x"); });
    const rpc = vi.fn(async () => ({ data: { success: true }, error: null }));
    expect((await run(client({ ...ORDER_ROW }, [{ id: "po_0" }], rpc))).status).toBe(200);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("non-promo order: no earlier-order lookup event", async () => {
    const rpc = vi.fn(async () => ({ data: { success: true }, error: null }));
    await run(client({ ...ORDER_ROW, promo_code_id: null }, [{ id: "po_0" }], rpc));
    expect(recordFailedEvent).not.toHaveBeenCalled();
  });
});
