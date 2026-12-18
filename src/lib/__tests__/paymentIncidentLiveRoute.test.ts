/**
 * The record-only incident rule on the LIVE webhook route (src/app/api/billing/razorpay/webhook/route.ts).
 *
 * #908 put payment.failed / refund.* / payment.dispute.* on a record-only incident path, but only in
 * netlify/functions/billing-razorpay-webhook.ts. Production is Cloudflare Pages, so the live route still answered
 * these events with "recorded and ignored" and wrote no incident flag at all: the owner review the feature exists
 * for never saw a failed payment. These tests pin the rule on the live route and pin the two handlers to the same
 * answer for the same event, so they cannot drift apart again.
 *
 * The money properties are the point: an incident changes no subscription state, and a replay never writes twice.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "node:crypto";

const h = vi.hoisted(() => ({
  recordFailedEvent: null as any,
  capture: null as any,
}));

vi.mock("@/lib/events/failedEvents", () => ({
  recordFailedEvent: (...args: any[]) => h.recordFailedEvent(...args),
}));
vi.mock("@/lib/analytics/posthogServer", () => ({
  capturePaymentEvent: (...args: any[]) => h.capture(...args),
  paymentPersonProperties: () => ({}),
}));

import { POST as liveWebhook } from "@/app/api/billing/razorpay/webhook/route";
import { createHandler as createNetlifyHandler } from "../../../netlify/functions/billing-razorpay-webhook";

const SECRET = "whsec_live_route_incident_test";
const originalEnv = { ...process.env };

function fakeAdmin(order: any = null) {
  const ops: { table: string; op: string; row?: any }[] = [];
  const webhookEvents = new Map<string, any>();
  const from = (table: string) => {
    const filters: Record<string, any> = {};
    const chain: any = {
      select: () => (ops.push({ table, op: "select" }), chain),
      eq: (col: string, val: any) => ((filters[col] = val), chain),
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        if (table === "webhook_events") return { data: webhookEvents.get(filters.event_id) ?? null, error: null };
        if (table === "payment_orders") return { data: order, error: null };
        return { data: null, error: null };
      },
      upsert: async (row: any) => {
        if (table === "webhook_events") webhookEvents.set(row.event_id, row);
        ops.push({ table, op: "upsert", row });
        return { error: null };
      },
      insert: async (row: any) => {
        ops.push({ table, op: "insert", row });
        return { error: null };
      },
      update: (row: any) => (ops.push({ table, op: "update", row }), chain),
    };
    return chain;
  };
  const rpc = vi.fn(async () => ({ data: null, error: null }));
  return { client: { from, rpc }, ops, rpc, webhookEvents };
}

function signed(body: object, headers: Record<string, string> = {}) {
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
  return { raw, headers: { "content-type": "application/json", "x-razorpay-signature": sig, ...headers } };
}

async function callLive(db: ReturnType<typeof fakeAdmin>, body: object, headers: Record<string, string> = {}) {
  const { raw, headers: hdrs } = signed(body, headers);
  const req = new Request("http://localhost:3000/api/billing/razorpay/webhook", { method: "POST", headers: hdrs, body: raw });
  (req as any).__testDeps = {
    getSupabaseAdmin: () => db.client,
    verifyUserNotBanned: async () => ({ isBlocked: false }),
    fetchFn: async () => {
      throw new Error("network is not allowed in this pack");
    },
  };
  const res = await liveWebhook(req);
  return { status: res.status, body: await res.json() };
}

async function callNetlify(db: ReturnType<typeof fakeAdmin>, body: object, headers: Record<string, string> = {}) {
  const { raw, headers: hdrs } = signed(body, headers);
  const handler = createNetlifyHandler({
    getSupabaseAdmin: () => db.client,
    verifyUserNotBanned: async () => ({ isBlocked: false }),
    fetchFn: (async () => {
      throw new Error("network is not allowed in this pack");
    }) as any,
  });
  const res = await handler({ httpMethod: "POST", headers: hdrs, body: raw });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

const failedPayment = (id = "evt_live_fail_1", paymentId = "pay_LIVE1") => ({
  id,
  event: "payment.failed",
  payload: { payment: { entity: { id: paymentId, order_id: "order_live_1", amount: 49900, currency: "INR", status: "failed", error_reason: "card_declined" } } },
});

const matchedOrder = { id: "po_1", provider: "razorpay", mode: "live", provider_order_id: "order_live_1", user_id: "user_live_1" };

beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    RAZORPAY_WEBHOOK_SECRET: SECRET,
    NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_live_liveRouteIncidentTest",
    RAZORPAY_KEY_SECRET: "live_route_test_key_secret",
    SUPABASE_SERVICE_ROLE_KEY: "live_route_test_service_role",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1",
  });
  h.recordFailedEvent = vi.fn(async () => ({ ok: true }));
  h.capture = vi.fn(async () => true);
});

afterEach(() => {
  process.env = { ...originalEnv };
});

describe("live webhook route: record-only provider incidents", () => {
  it("payment.failed is recorded for owner review and changes no subscription state", async () => {
    const db = fakeAdmin(matchedOrder);
    const res = await callLive(db, failedPayment());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      received: true,
      recorded: true,
      recordOnly: true,
      event: "payment.failed",
      eventId: "evt_live_fail_1",
    });
    // No state change: no RPC, no write to subscriptions, orders or anything else.
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.ops.filter((o) => !["webhook_events", "payment_orders"].includes(o.table))).toEqual([]);
    expect(db.ops.filter((o) => o.op !== "select")).toEqual([
      { table: "webhook_events", op: "upsert", row: { event_id: "evt_live_fail_1", provider: "razorpay", event_type: "payment.failed" } },
    ]);
    // The incident itself is keyed by the payment, so a second delivery of the same payment refreshes one row.
    expect(h.recordFailedEvent).toHaveBeenCalledTimes(1);
    expect(h.recordFailedEvent.mock.calls[0][0]).toMatchObject({
      source: "razorpay_payment_incident",
      eventId: "payment.failed:pay_LIVE1",
    });
    // The billing fact still reaches analytics, against the person the matched order names.
    expect(h.capture).toHaveBeenCalledTimes(1);
    expect(h.capture.mock.calls[0][0]).toMatchObject({ distinctId: "user_live_1", event: "payment_failed", mode: "live" });
  });

  it("records the incident even when analytics capture throws", async () => {
    // THIS IS A GUARD, NOT A DESCRIPTION OF A LIVE FAILURE. A PostHog outage cannot reach this assertion today: the
    // capture path wraps its fetch and returns ok:false, recordCaptureFailure has its own catch, and
    // resolvePostHogConfig is pure - so the cause is caught twice before it could ever get here. Saying otherwise
    // would send the next person to verify it against a real outage, find it never fires, and conclude the guard is
    // broken rather than the comment.
    //
    // What is reachable is a future change to the capture - the route's own `await getCloudflareEnv()` in the
    // argument list, or anything a later edit adds ahead of it. The case exists so that a capture failure cannot take
    // the record with it, and it will bite the day someone removes one of those two internal catches.
    //
    // The incident row is the record of a failed payment - the thing the owner reviews. Asserting the response alone
    // would not prove this: the row could be written and then lost to a throw before the reply.
    const db = fakeAdmin(matchedOrder);
    h.capture.mockImplementationOnce(() => {
      throw new Error("posthog unreachable");
    });
    await callLive(db, failedPayment()).catch(() => undefined);

    expect(h.recordFailedEvent).toHaveBeenCalledTimes(1);
    expect(h.recordFailedEvent.mock.calls[0][0]).toMatchObject({
      source: "razorpay_payment_incident",
      eventId: "payment.failed:pay_LIVE1",
    });
    // The receipt is NOT written, and that is a gap rather than the property this test is about: the capture sits
    // before the receipt upsert, so a throw skips it and Razorpay's retry re-runs the incident path. The row is keyed
    // by the payment, so the retry refreshes one row rather than creating a second - the record survives, the dedupe
    // does not. Pinned as it is so the day it changes is a decision rather than a surprise.
    expect(db.ops.filter((o) => o.op !== "select" && o.table === "webhook_events")).toEqual([]);
  });

  it("a replay of the same event id returns alreadyProcessed and records the incident once", async () => {
    const db = fakeAdmin(matchedOrder);
    const first = await callLive(db, failedPayment());
    const second = await callLive(db, failedPayment());

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body).toMatchObject({ received: true, alreadyProcessed: true, eventId: "evt_live_fail_1" });
    expect(h.recordFailedEvent).toHaveBeenCalledTimes(1);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("a payment.failed with no payment entity is rejected before any DB access", async () => {
    const db = fakeAdmin(matchedOrder);
    const res = await callLive(db, { id: "evt_empty", event: "payment.failed", payload: {} });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "MALFORMED_PAYLOAD" });
    expect(db.ops).toEqual([]);
    expect(h.recordFailedEvent).not.toHaveBeenCalled();
  });

  it("refund.processed is recorded but never becomes an analytics event", async () => {
    const db = fakeAdmin(null);
    const res = await callLive(db, {
      id: "evt_refund_1",
      event: "refund.processed",
      payload: { payment: { entity: { id: "pay_R1", order_id: "order_live_1" } }, refund: { entity: { id: "rfnd_1", payment_id: "pay_R1", amount: 49900, currency: "INR", status: "processed" } } },
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ received: true, recorded: true, recordOnly: true, event: "refund.processed" });
    expect(h.recordFailedEvent).toHaveBeenCalledTimes(1);
    expect(h.recordFailedEvent.mock.calls[0][0]).toMatchObject({ eventId: "refund.processed:rfnd_1" });
    expect(h.capture).not.toHaveBeenCalled();
  });

  it("an incident that cannot be recorded returns 500 and writes no receipt, so Razorpay retries", async () => {
    h.recordFailedEvent = vi.fn(async () => ({ ok: false }));
    const db = fakeAdmin(matchedOrder);
    const res = await callLive(db, failedPayment());

    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ code: "INCIDENT_RECORD_FAILED" });
    expect(db.ops.filter((o) => o.table === "webhook_events" && o.op === "upsert")).toEqual([]);
  });

  it("an event with no handler rule is still acknowledged and ignored", async () => {
    const db = fakeAdmin(null);
    const res = await callLive(db, { id: "evt_auth_1", event: "payment.authorized", payload: {} });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ received: true, ignored: true, event: "payment.authorized" });
    expect(h.recordFailedEvent).not.toHaveBeenCalled();
    expect(db.ops.filter((o) => o.op === "upsert")).toHaveLength(1);
  });

  it("the two handlers answer payment.failed the same way, so they cannot drift apart again", async () => {
    const live = await callLive(fakeAdmin(matchedOrder), failedPayment("evt_parity_1", "pay_PARITY"));
    const netlify = await callNetlify(fakeAdmin(matchedOrder), failedPayment("evt_parity_1", "pay_PARITY"));
    expect(live).toEqual(netlify);

    const liveReplay = await callLive(fakeAdmin(matchedOrder), failedPayment("evt_parity_2", "pay_PARITY2"));
    const netlifyReplay = await callNetlify(fakeAdmin(matchedOrder), failedPayment("evt_parity_2", "pay_PARITY2"));
    expect(liveReplay).toEqual(netlifyReplay);
  });
});
