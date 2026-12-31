import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "node:crypto";

const recordFailedEvent = vi.fn(async (..._args: any[]) => ({ ok: true }));
vi.mock("@/lib/events/failedEvents", () => ({ recordFailedEvent: (...args: any[]) => (recordFailedEvent as any)(...args) }));

import { POST as liveWebhookPost } from "@/app/api/billing/razorpay/webhook/route";

/* 30 Dec 2026: Razorpay sends payment.captured and order.paid for a subscription charge too, with an order id we never
   created, because subscription.activated / subscription.charged are what grant it. This route used to answer 404 for
   those. Razorpay counts any non-2xx as a failed delivery, retries for 24 hours and then disables the webhook - which
   would silently stop access for one-time buyers and renewals alike. These cells pin the answer and the fact that
   nothing is granted here. */

const SECRET = "whsec_subscription_order_events_test";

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

function mockDb(order: any) {
  const rpc = vi.fn(async () => ({ data: { success: true }, error: null }));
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

const signed = (body: object) => {
  const raw = JSON.stringify(body);
  return { raw, sig: crypto.createHmac("sha256", SECRET).update(raw).digest("hex") };
};

describe("order events that belong to a subscription answer 200 and grant nothing", () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    Object.assign(process.env, {
      NEXT_PUBLIC_BILLING_ENABLED: "true",
      NEXT_PUBLIC_AUTORENEW_ENABLED: "true",
      RAZORPAY_WEBHOOK_SECRET: SECRET,
      NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_sub_events_key",
      RAZORPAY_KEY_SECRET: "rzp_test_sub_events_secret",
      RAZORPAY_MODE: "test",
    });
    recordFailedEvent.mockClear();
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("payment.captured carrying a subscription_id gets 200 and grants nothing", async () => {
    const { client, rpc } = mockDb(null);
    const handler = createHandler({ getSupabaseAdmin: () => client });

    const { raw, sig } = signed({
      event: "payment.captured",
      payload: {
        payment: {
          entity: { id: "pay_sub_1", order_id: "order_we_never_made", amount: 49900, subscription_id: "sub_abc" },
        },
      },
    });
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_sub_1" }, body: raw });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ ignored: true, reason: "HANDLED_BY_SUBSCRIPTION_EVENT", subscriptionId: "sub_abc" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("order.paid whose order entity carries a subscription_id gets 200 and grants nothing", async () => {
    const { client, rpc } = mockDb(null);
    const handler = createHandler({ getSupabaseAdmin: () => client });

    const { raw, sig } = signed({
      event: "order.paid",
      payload: { order: { entity: { id: "order_we_never_made", subscription_id: "sub_def" } } },
    });
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_sub_2" }, body: raw });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ ignored: true, subscriptionId: "sub_def" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a genuine one-time order we do not have is still 404", async () => {
    const { client } = mockDb(null);
    const handler = createHandler({ getSupabaseAdmin: () => client });

    const { raw, sig } = signed({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_one_off", order_id: "order_unknown", amount: 49900 } } },
    });
    const res = await handler({ httpMethod: "POST", headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_one_1" }, body: raw });

    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body).code).toBe("ORDER_NOT_FOUND");
  });
});
