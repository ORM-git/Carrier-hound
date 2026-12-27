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
  const seen = new Set<string>();
  const from = (table: string) => {
    const chain: any = {
      select: () => chain,
      is: () => chain,
      delete: () => {
        const del: any = {
          eq: (_k: string, v: any) => {
            seen.delete(v);
            return del;
          },
          then: (resolve: any) => resolve({ data: null, error: null }),
        };
        return del;
      },
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: table === "payment_orders" ? order : null, error: null }),
      update: () => chain,
      upsert: async () => ({ error: null }),
      insert: (row: any) => {
        const claimedId = row?.event_id ?? "evt_claim";
        const duplicate = seen.has(claimedId);
        seen.add(claimedId);
        const claimResult = duplicate ? { data: [], error: null } : { data: [{ event_id: claimedId }], error: null };
        const pending: any = Promise.resolve(claimResult);
        pending.select = () => Promise.resolve(claimResult);
        return pending;
      },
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

  /* Money, 20 Dec. The expensive shape: a charge the provider took, whose grant fails, answered as success. If the
     handler returns 200 here, Razorpay treats the delivery as done and never retries, the reader has paid and been
     granted nothing, and nothing anywhere says so. Mutation showed all 57 webhook cells still passed with this branch
     removed - the failure fell through to `fulfilled: true`. These assertions are about what the reader and the record
     end up with, not about which branch ran. */
  it("does not tell the provider a charge succeeded when the grant failed", async () => {
    const order = {
      id: "po_g",
      provider: "razorpay",
      mode: "live",
      user_id: "u_grant",
      status: "created",
      plan_code: "pro_monthly",
      amount_paise: 79900,
      currency: "INR",
      provider_order_id: "sub_live_g",
      metadata: {},
    };
    const { client } = mockDb(order, { success: false, error: "fulfilment rpc failed" });
    const handler = createHandler({ getSupabaseAdmin: () => client, verifyUserNotBanned: async () => ({ isBlocked: false }) });

    const { raw, sig } = signed({
      event: "subscription.charged",
      payload: { subscription: { entity: { id: "sub_live_g" } }, payment: { entity: { id: "pay_sub_g", amount: 79900, currency: "INR" } } },
    });
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_g1" }, body: raw });
    const body = JSON.parse(res.body);

    // The provider must not be told this delivery succeeded, or it will never retry a charge the reader paid for.
    expect(res.statusCode).not.toBe(200);
    expect(body.fulfilled).not.toBe(true);
    expect(body.received).not.toBe(true);
    // The failure is recorded somewhere a person can find it.
    expect(recordFailedEvent).toHaveBeenCalledTimes(1);
    // And no billing fact claims a completed payment for a grant that did not happen.
    expect(captureCalls).toHaveLength(0);
  });

  /* Money, 20 Dec. Redelivery is the normal case, not the edge case: Razorpay retries a delivery whenever it does not
     see a 2xx in time, and a timeout on a delivery that actually succeeded is routine. For lifecycle events
     (cancelled, halted, paused, resumed) the webhook_events receipt is the only thing that stops the retry being
     applied twice, and mutation showed all 57 webhook cells still passed with that short-circuit removed - nothing in
     the suite delivered the same event id twice. This one does, and asserts one lifecycle write for one event. */
  it("applies a redelivered lifecycle event once", async () => {
    const order = {
      id: "po_d",
      provider: "razorpay",
      mode: "live",
      user_id: "u_dup",
      status: "created",
      plan_code: "pro_monthly",
      amount_paise: 79900,
      currency: "INR",
      provider_order_id: "sub_live_d",
      metadata: {},
    };
    const delivered = new Set<string>();
    const rpc = vi.fn(async () => ({ data: { success: true }, error: null }));
    const from = (table: string) => {
      const chain: any = {
        select: () => chain,
        is: () => chain,
        delete: () => {
          const del: any = {
            eq: (_k: string, v: any) => {
              delivered.delete(v);
              return del;
            },
            then: (resolve: any) => resolve({ data: null, error: null }),
          };
          return del;
        },
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({
          data:
            table === "payment_orders"
              ? order
              : table === "webhook_events" && delivered.has("evt_dup_1")
                ? { event_id: "evt_dup_1" }
                : null,
          error: null,
        }),
        update: () => chain,
        upsert: async (row: any) => {
          if (table === "webhook_events") delivered.add(row?.event_id ?? "evt_dup_1");
          return { error: null };
        },
        insert: (row: any) => {
          const claimedId = row?.event_id ?? "evt_dup_1";
          const duplicate = table === "webhook_events" && delivered.has(claimedId);
          if (table === "webhook_events") delivered.add(claimedId);
          const claimResult = duplicate ? { data: [], error: null } : { data: [{ event_id: claimedId }], error: null };
          const pending: any = Promise.resolve(claimResult);
          pending.select = () => Promise.resolve(claimResult);
          return pending;
        },
        then: (resolve: any) => resolve({ data: null, error: null }),
      };
      return chain;
    };
    const handler = createHandler({
      getSupabaseAdmin: () => ({ from, rpc }),
      verifyUserNotBanned: async () => ({ isBlocked: false }),
    });

    const { raw, sig } = signed({
      event: "subscription.cancelled",
      payload: { subscription: { entity: { id: "sub_live_d" } } },
    });
    const headers = { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_dup_1" };

    const first = await handler({ httpMethod: "POST", headers, body: raw });
    expect(first.statusCode).toBe(200);
    expect(rpc).toHaveBeenCalledTimes(1);

    const second = await handler({ httpMethod: "POST", headers, body: raw });
    expect(second.statusCode).toBe(200);
    expect(JSON.parse(second.body).alreadyProcessed).toBe(true);
    // One lifecycle write for one cancellation, however many times it is delivered.
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  /* Money, 20 Dec. A retried charge must be counted once. The RPC answers already_processed for a payment it has
     already granted, and the route uses that to skip the billing capture - the line whose own comment says "must not
     be counted twice". Replacing that condition with `if (true)` left 33 cells green across the payment suites, so
     this cell is the only thing that holds it. Reds when the capture stops consulting already_processed. */
  it("counts a retried charge once, not twice", async () => {
    const order = {
      id: "po_r",
      provider: "razorpay",
      mode: "live",
      user_id: "u_retry",
      status: "created",
      plan_code: "pro_monthly",
      amount_paise: 79900,
      currency: "INR",
      provider_order_id: "sub_live_r",
      metadata: {},
    };
    const { client } = mockDb(order, { success: true, is_pro: true, already_processed: true });
    const handler = createHandler({ getSupabaseAdmin: () => client, verifyUserNotBanned: async () => ({ isBlocked: false }) });

    const { raw, sig } = signed({
      event: "subscription.charged",
      payload: { subscription: { entity: { id: "sub_live_r" } }, payment: { entity: { id: "pay_sub_r", amount: 79900, currency: "INR" } } },
    });
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_r1" }, body: raw });

    expect(res.statusCode).toBe(200);
    expect(captureCalls).toHaveLength(0);
  });

  /* Access, 20 Dec. The subscription lookup before a grant used to drop its error: on a DB blip subRow was null, so
     the provider, mode and banned-user refusals were all skipped and the handler walked on to the grant. This asserts
     the route fails closed instead - no grant attempted, and the provider told this delivery did not succeed, so a
     retry is possible once the database is back. Reds against the code that dropped the error. */
  it("refuses to grant when the subscription lookup itself fails", async () => {
    const rpc = vi.fn(async () => ({ data: { success: true, is_pro: true }, error: null }));
    const from = (table: string) => {
      const chain: any = {
        select: () => chain,
        is: () => chain,
        delete: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () =>
          table === "subscriptions"
            ? { data: null, error: { message: "connection reset" } }
            : { data: null, error: null },
        update: () => chain,
        upsert: async () => ({ error: null }),
        insert: (row: any) => {
          const claimResult = { data: [{ event_id: row?.event_id ?? "evt_claim" }], error: null };
          const pending: any = Promise.resolve(claimResult);
          pending.select = () => Promise.resolve(claimResult);
          return pending;
        },
        then: (resolve: any) => resolve({ data: null, error: null }),
      };
      return chain;
    };
    const handler = createHandler({
      getSupabaseAdmin: () => ({ from, rpc }),
      verifyUserNotBanned: async () => ({ isBlocked: false }),
    });

    const { raw, sig } = signed({
      event: "subscription.charged",
      payload: { subscription: { entity: { id: "sub_live_le" } }, payment: { entity: { id: "pay_sub_le", amount: 79900, currency: "INR" } } },
    });
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_le1" }, body: raw });
    const body = JSON.parse(res.body);

    expect(res.statusCode).not.toBe(200);
    expect(body.fulfilled).not.toBe(true);
    expect(rpc).not.toHaveBeenCalled();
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
