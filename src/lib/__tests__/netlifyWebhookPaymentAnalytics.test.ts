/**
 * Wiring test for the server-side billing analytics capture: payment_completed must fire once, from the
 * webhook path that confirms the payment, and only for a live-mode payment that this delivery fulfilled.
 * The capture itself is unit-tested in src/lib/analytics/__tests__/posthogServer.test.ts; this file proves
 * the webhook calls it at the right moment and nowhere else.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "node:crypto";

const recordFailedEvent = vi.fn(async (..._args: any[]) => ({ ok: true }));
vi.mock("@/lib/events/failedEvents", () => ({ recordFailedEvent: (...args: any[]) => (recordFailedEvent as any)(...args) }));

import { POST as liveWebhookPost } from "@/app/api/billing/razorpay/webhook/route";

// The Netlify webhook function is deleted - that host serves the static export only and 404s on every function path.
// This keeps the factory shape these cases already use and points it at the route that actually answers, so every case
// and every assertion below stays as it was.
const createHandler = (deps: any) => async (event: any) => {
  const req = new Request("http://localhost:3000/api/billing/razorpay/webhook", {
    method: event.httpMethod || "POST",
    headers: event.headers,
    body: event.body,
  });
  (req as any).__testDeps = {
    getSupabaseAdmin: deps.getSupabaseAdmin,
    verifyUserNotBanned: deps.verifyUserNotBanned ?? (async () => ({ isBlocked: false })),
    fetchFn: deps.fetchFn,
  };
  const res = await liveWebhookPost(req);
  return { statusCode: res.status, body: await res.text() };
};


const SECRET = "whsec_payment_analytics_test";

function mockDb(order: any, rpcResult: any) {
  const rpc = vi.fn(async () => ({ data: rpcResult, error: null }));
  const from = (table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: table === "payment_orders" ? order : null, error: null }),
      update: () => chain,
      upsert: async () => ({ error: null }),
      insert: async () => ({ error: null }),
      then: (resolve: any) => resolve({ data: null, error: null }),
    };
    return chain;
  };
  return { client: { from, rpc }, rpc };
}

function signed(body: object) {
  const raw = JSON.stringify(body);
  return { raw, sig: crypto.createHmac("sha256", SECRET).update(raw).digest("hex") };
}

function orderPaid(orderId: string, userId: string, paymentId = "pay_1") {
  return signed({
    event: "order.paid",
    payload: {
      order: { entity: { id: orderId, notes: { user_id: userId } } },
      payment: { entity: { id: paymentId, amount: 79900, currency: "INR" } },
    },
  });
}

describe("Netlify webhook: payment_completed is a server-side billing fact", () => {
  const originalEnv = { ...process.env };
  let captureCalls: any[];

  beforeEach(() => {
    captureCalls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        captureCalls.push({ url: String(url), body: JSON.parse(String(init?.body || "{}")) });
        return new Response("{}", { status: 200 });
      }),
    );
    Object.assign(process.env, {
      NEXT_PUBLIC_BILLING_ENABLED: "true",
      NEXT_PUBLIC_AUTORENEW_ENABLED: "true",
      RAZORPAY_WEBHOOK_SECRET: SECRET,
      NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_live_payment_analytics",
      RAZORPAY_KEY_SECRET: "live_secret",
      NEXT_PUBLIC_POSTHOG_KEY: "phc_payment_analytics",
      NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
    });
    recordFailedEvent.mockClear();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  it("fires one payment_completed for the delivery that flips the order to paid", async () => {
    const order = {
      id: "po_1",
      provider: "razorpay",
      mode: "live",
      user_id: "u_live",
      status: "created",
      plan_code: "pro_monthly",
      addon_code: null,
      amount_paise: 79900,
      currency: "INR",
      provider_order_id: "order_live_1",
    };
    const { client } = mockDb(order, { success: true, is_pro: true });
    const handler = createHandler({ getSupabaseAdmin: () => client, verifyUserNotBanned: async () => ({ isBlocked: false }) });

    const { raw, sig } = orderPaid("order_live_1", "u_live");
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_a1" }, body: raw });

    expect(res.statusCode).toBe(200);
    expect(captureCalls).toHaveLength(1);
    const { url, body } = captureCalls[0];
    expect(url).toBe("https://us.i.posthog.com/capture/");
    expect(body.event).toBe("payment_completed");
    expect(body.distinct_id).toBe("u_live");
    expect(body.properties).toMatchObject({
      provider: "razorpay",
      plan: "pro_monthly",
      payment_kind: "plan",
      environment: "live",
      amount: 799,
      currency: "INR",
      $insert_id: "payment_completed:order_live_1",
    });
    expect(body.properties.$set).toMatchObject({ is_paid: true, plan: "pro_monthly" });
    expect(typeof body.properties.$set.paid_at).toBe("string");
  });

  it("stays silent when the provider retries and the order is already paid", async () => {
    const order = {
      id: "po_1",
      provider: "razorpay",
      mode: "live",
      user_id: "u_live",
      status: "created",
      plan_code: "pro_monthly",
      addon_code: null,
      amount_paise: 79900,
      currency: "INR",
      provider_order_id: "order_live_1",
    };
    const { client } = mockDb(order, { success: true, already_paid: true });
    const handler = createHandler({ getSupabaseAdmin: () => client, verifyUserNotBanned: async () => ({ isBlocked: false }) });

    const { raw, sig } = orderPaid("order_live_1", "u_live");
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_a2" }, body: raw });

    expect(res.statusCode).toBe(200);
    expect(captureCalls).toHaveLength(0);
  });

  it("never counts a test-mode order", async () => {
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_payment_analytics";
    const order = {
      id: "po_t",
      provider: "razorpay",
      mode: "test",
      user_id: "u_test",
      status: "created",
      plan_code: "pro_monthly",
      addon_code: null,
      amount_paise: 79900,
      currency: "INR",
      provider_order_id: "order_test_1",
    };
    const { client } = mockDb(order, { success: true });
    const handler = createHandler({ getSupabaseAdmin: () => client, verifyUserNotBanned: async () => ({ isBlocked: false }) });

    const { raw, sig } = orderPaid("order_test_1", "u_test");
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_a3" }, body: raw });

    expect(res.statusCode).toBe(200);
    expect(captureCalls).toHaveLength(0);
  });

  it("fires payment_completed for a charged subscription cycle, tagged as a renewal", async () => {
    const order = {
      id: "po_sub",
      provider: "razorpay",
      mode: "live",
      user_id: "u_sub",
      status: "created",
      plan_code: "pro_monthly",
      amount_paise: 79900,
      currency: "INR",
      provider_order_id: "sub_live_1",
      metadata: {},
    };
    const { client } = mockDb(order, { success: true, is_pro: true, already_processed: false });
    const handler = createHandler({ getSupabaseAdmin: () => client, verifyUserNotBanned: async () => ({ isBlocked: false }) });

    const { raw, sig } = signed({
      event: "subscription.charged",
      payload: { subscription: { entity: { id: "sub_live_1" } }, payment: { entity: { id: "pay_sub_1", amount: 79900, currency: "INR" } } },
    });
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_a4" }, body: raw });

    expect(res.statusCode).toBe(200);
    expect(captureCalls).toHaveLength(1);
    expect(captureCalls[0].body.properties).toMatchObject({
      payment_kind: "renewal",
      $insert_id: "payment_completed:pay_sub_1",
    });
  });

  it("fires payment_failed with a reason code and no person properties", async () => {
    const order = {
      id: "po_f",
      provider: "razorpay",
      mode: "live",
      user_id: "u_fail",
      status: "created",
      plan_code: "pro_monthly",
      amount_paise: 79900,
      currency: "INR",
      provider_order_id: "order_live_f",
    };
    const { client } = mockDb(order, { success: true });
    const handler = createHandler({ getSupabaseAdmin: () => client, verifyUserNotBanned: async () => ({ isBlocked: false }) });

    const { raw, sig } = signed({
      event: "payment.failed",
      payload: {
        payment: {
          entity: {
            id: "pay_failed_1",
            order_id: "order_live_f",
            amount: 79900,
            currency: "INR",
            status: "failed",
            captured: false,
            error_code: "BAD_REQUEST_ERROR",
            error_reason: "payment_failed",
          },
        },
      },
    });
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_a5" }, body: raw });

    expect(res.statusCode).toBe(200);
    expect(captureCalls).toHaveLength(1);
    const { body } = captureCalls[0];
    expect(body.event).toBe("payment_failed");
    expect(body.distinct_id).toBe("u_fail");
    expect(body.properties.reason).toBe("payment_failed");
    expect(body.properties.$insert_id).toBe("payment_failed:pay_failed_1");
    expect(body.properties).not.toHaveProperty("$set");
  });
});
