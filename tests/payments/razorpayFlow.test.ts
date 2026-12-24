/**
 * Offline payment flow pack (row 5 remainder). Fully mocked: no network, no real keys, no live payment.
 *
 * Two layers, both as the code stands today (asserts ACTUAL behaviour, fixes nothing):
 *   1. the webhook route (src/app/api/billing/razorpay/webhook/route.ts) via its __testDeps seam (fake Supabase admin).
 *      The webhook only forwards to SQL RPCs; the RPC results below are mocked to the shapes the
 *      migrations 20261115a/20261120b return (status / cancel_at_period_end / grace_period_end).
 *   2. src/lib/billing/serverEntitlement.ts getServerEntitlement(), the server gate used by the Pro routes,
 *      fed the subscriptions row those RPCs would leave behind (Supabase client mocked).
 * The SQL itself is not executed here, so "row after RPC" is taken from reading the migration, not proven.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "node:crypto";

const h = vi.hoisted(() => ({
  entitlementRow: null as any,
  recordFailedEvent: null as any,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: h.entitlementRow, error: null }),
    };
    return { from: () => chain };
  },
}));

vi.mock("@/lib/events/failedEvents", () => ({
  recordFailedEvent: (...args: any[]) => h.recordFailedEvent?.(...args),
}));

import { POST as handleNextWebhook } from "../../src/app/api/billing/razorpay/webhook/route";
import { getServerEntitlement } from "../../src/lib/billing/serverEntitlement";

const SECRET = "whsec_offline_pack_not_a_real_secret";
const NOW = new Date("2026-12-03T06:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

type RpcImpl = (name: string, args: any) => any;

function fakeAdmin(rpcImpl: RpcImpl) {
  const webhookEvents = new Map<string, any>();
  const writes: { table: string; op: string; row: any; error: any }[] = [];
  const rpc = vi.fn(async (name: string, args: any) => ({ data: rpcImpl(name, args), error: null }));
  const from = (table: string) => {
    const filters: Record<string, any> = {};
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => ((filters[col] = val), chain),
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({
        data: table === "webhook_events" ? webhookEvents.get(filters.event_id) ?? null : null,
        error: null,
      }),
      upsert: async (row: any) => {
        if (table === "webhook_events") webhookEvents.set(row.event_id, row);
        writes.push({ table, op: "upsert", row, error: null });
        return { error: null };
      },
      insert: async (row: any) => {
        // Mirrors the unique event_id constraint: a second insert of the same id errors.
        const error =
          table === "webhook_events" && webhookEvents.has(row.event_id)
            ? { code: "23505", message: "duplicate key value violates unique constraint" }
            : null;
        if (!error && table === "webhook_events") webhookEvents.set(row.event_id, row);
        writes.push({ table, op: "insert", row, error });
        return { error };
      },
      update: (row: any) => (writes.push({ table, op: "update", row, error: null }), chain),
    };
    return chain;
  };
  return { client: { from, rpc }, rpc, writes, webhookEvents };
}

function post(body: object) {
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
  return { httpMethod: "POST", headers: { "x-razorpay-signature": sig }, body: raw };
}

function subEvent(event: string, id: string, extra: any = {}) {
  return {
    id,
    event,
    created_at: Math.floor(NOW.getTime() / 1000),
    payload: {
      subscription: { entity: { id: "sub_OFFLINE1", status: "active" } },
      ...extra,
    },
  };
}

const activatedEvent = (id = "evt_activated_1") =>
  subEvent("subscription.activated", id, {
    payment: { entity: { id: "pay_OFFLINE1", amount: 39900, currency: "INR", subscription_id: "sub_OFFLINE1" } },
  });

function makeHandler(rpcImpl: RpcImpl) {
  const db = fakeAdmin(rpcImpl);
  // The live route, not the retired Netlify function: production is Cloudflare Pages and the Netlify host serves the
  // static export only, so every function path 404s there. Same event-in / { statusCode, body }-out shape the pack
  // already uses, so the cases below did not move.
  const handler = async (event: any) => {
    const req = new Request("http://localhost:3000/api/billing/razorpay/webhook", {
      method: event.httpMethod || "POST",
      headers: event.headers,
      body: event.body,
    });
    (req as any).__testDeps = {
      getSupabaseAdmin: () => db.client,
      verifyUserNotBanned: async () => ({ isBlocked: false }),
      fetchFn: async () => {
        throw new Error("network is not allowed in this pack");
      },
    };
    const res = await handleNextWebhook(req);
    return { statusCode: res.status, body: await res.text(), headers: Object.fromEntries(res.headers) };
  };
  return { handler, db };
}

const lifecycleRpc = (fields: any): RpcImpl => (name, args) =>
  name === "handle_subscription_lifecycle_event"
    ? { success: true, applied: true, event_type: args.p_event_type, subscription_id: args.p_razorpay_subscription_id, ...fields }
    : { success: false, code: "UNEXPECTED_RPC" };

async function entitlementFor(row: any, at: Date) {
  h.entitlementRow = row;
  vi.setSystemTime(at);
  return getServerEntitlement("user_offline_1");
}

describe("offline payment flow pack (mocked Razorpay, current behaviour)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    Object.assign(process.env, {
      NEXT_PUBLIC_BILLING_ENABLED: "true",
      NEXT_PUBLIC_AUTORENEW_ENABLED: "true",
      RAZORPAY_WEBHOOK_SECRET: SECRET,
      NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_offlinepack_fake",
      RAZORPAY_KEY_SECRET: "offline_pack_fake_secret",
      SUPABASE_SERVICE_ROLE_KEY: "offline_pack_fake_service_role",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1",
    });
    h.entitlementRow = null;
    h.recordFailedEvent = vi.fn(async () => ({ ok: true }));
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...originalEnv };
  });

  describe("subscription activated -> access granted", () => {
    it("webhook forwards the paid cycle to fulfil_subscription_renewal and records the event", async () => {
      const { handler, db } = makeHandler(() => ({ success: true, already_processed: false, is_pro: true }));
      const res = await handler(post(activatedEvent()));
      const body = JSON.parse(res.body);

      expect(res.statusCode).toBe(200);
      expect(body).toMatchObject({ received: true, fulfilled: true, renewed: true, alreadyProcessed: false, testMode: true });
      // Test-mode keys never report isPro in the response (live && is_pro).
      expect(body.isPro).toBe(false);
      expect(db.rpc).toHaveBeenCalledTimes(1);
      expect(db.rpc).toHaveBeenCalledWith("fulfil_subscription_renewal", {
        p_razorpay_subscription_id: "sub_OFFLINE1",
        p_payment_id: "pay_OFFLINE1",
        p_expected_mode: "test",
        p_amount_paise: 39900,
        p_event_timestamp: Math.floor(NOW.getTime() / 1000),
      });
      expect(db.webhookEvents.has("evt_activated_1")).toBe(true);
    });

    it("the active row the RPC writes grants Pro until current_period_end", async () => {
      const row = { status: "active", plan_id: "weekly", current_period_end: iso(NOW.getTime() + 7 * DAY), grace_period_end: null };
      const ent = await entitlementFor(row, NOW);
      expect(ent).toMatchObject({ isPro: true, status: "active", inGracePeriod: false });
    });

    // Rewritten 24 Dec 2026, and this cell used to assert the bug. It read "with auto-renew dormant,
    // subscription.* is acknowledged and ignored (no grant)" - a 200 {ignored: AUTORENEW_DISABLED} with no RPC -
    // which tells Razorpay "delivered, stop retrying" while a real charge takes the customer's money and no access is
    // granted and nothing records that they paid. The flag gates CREATING a mandate (the subscription route refuses at
    // 503 before auth), never honouring one: turning the flag off after a single mandate exists must not silently take
    // money every cycle. So with the flag off a paid event is still processed, and the RPC is still called.
    it("with auto-renew dormant, a paid subscription.* event is still honoured, not acknowledged-and-ignored", async () => {
      process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
      const { handler, db } = makeHandler(() => ({ success: true }));
      const res = await handler(post(activatedEvent()));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).not.toMatchObject({ ignored: true });
      expect(db.rpc).toHaveBeenCalled();
    });

    it("no subscription row -> free", async () => {
      expect(await entitlementFor(null, NOW)).toMatchObject({ isPro: false, status: "none" });
    });
  });

  describe("payment failed -> grace / denied", () => {
    // Rule since #908 (4 Dec, f0d0b029): a failed payment is recorded as a record-only provider incident, so the
    // owner can see it, and it still moves no subscription state - no RPC, no subscriptions write, no dunning.
    it("payment.failed records a record-only incident and changes no subscription state: no RPC, no subscriptions write", async () => {
      const { handler, db } = makeHandler(() => ({ success: true }));
      const res = await handler(
        post({ id: "evt_payfail_1", event: "payment.failed", payload: { payment: { entity: { id: "pay_F1", subscription_id: "sub_OFFLINE1" } } } })
      );
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({
        received: true,
        recorded: true,
        recordOnly: true,
        event: "payment.failed",
        eventId: "evt_payfail_1",
      });
      expect(db.rpc).not.toHaveBeenCalled();
      expect(db.writes.filter((w) => w.table === "subscriptions")).toEqual([]);
      // The only write is the dedupe receipt; the incident itself goes through recordFailedEvent, keyed by the
      // payment, not by the delivery id.
      expect(db.writes).toEqual([
        { table: "webhook_events", op: "upsert", row: { event_id: "evt_payfail_1", provider: "razorpay", event_type: "payment.failed" }, error: null },
      ]);
      expect(h.recordFailedEvent).toHaveBeenCalledTimes(1);
      expect(h.recordFailedEvent.mock.calls[0][0]).toMatchObject({
        source: "razorpay_payment_incident",
        eventId: "payment.failed:pay_F1",
      });
    });

    it("so an active row stays Pro after a failed payment, until its period ends", async () => {
      const row = { status: "active", plan_id: "weekly", current_period_end: iso(NOW.getTime() + DAY), grace_period_end: null };
      expect((await entitlementFor(row, NOW)).isPro).toBe(true);
      expect((await entitlementFor(row, new Date(NOW.getTime() + 2 * DAY))).isPro).toBe(false);
    });

    it("subscription.pending -> lifecycle RPC; in_grace_period row is Pro inside 7-day grace, free after", async () => {
      const graceEnd = iso(NOW.getTime() + 7 * DAY);
      const { handler, db } = makeHandler(lifecycleRpc({ status: "in_grace_period", cancel_at_period_end: false, grace_period_end: graceEnd }));
      const res = await handler(post(subEvent("subscription.pending", "evt_pending_1")));
      const body = JSON.parse(res.body);
      expect(res.statusCode).toBe(200);
      expect(body).toMatchObject({ applied: true, status: "in_grace_period", grace_period_end: graceEnd });
      expect(db.rpc).toHaveBeenCalledWith("handle_subscription_lifecycle_event", {
        p_razorpay_subscription_id: "sub_OFFLINE1",
        p_event_type: "subscription.pending",
        p_event_timestamp: Math.floor(NOW.getTime() / 1000),
        p_expected_mode: "test",
      });

      const row = { status: "in_grace_period", plan_id: "weekly", current_period_end: iso(NOW.getTime() - DAY), grace_period_end: graceEnd };
      expect(await entitlementFor(row, NOW)).toMatchObject({ isPro: true, inGracePeriod: true, graceDaysLeft: 7 });
      expect((await entitlementFor(row, new Date(NOW.getTime() + 8 * DAY))).isPro).toBe(false);
    });

    it("subscription.halted -> past_due row with grace cleared is denied immediately", async () => {
      const { handler } = makeHandler(lifecycleRpc({ status: "past_due", cancel_at_period_end: false, grace_period_end: null }));
      const res = await handler(post(subEvent("subscription.halted", "evt_halted_1")));
      expect(JSON.parse(res.body)).toMatchObject({ applied: true, status: "past_due", grace_period_end: null });

      // Even with paid time left on current_period_end, past_due is not Pro (current gate behaviour).
      const row = { status: "past_due", plan_id: "weekly", current_period_end: iso(NOW.getTime() + 3 * DAY), grace_period_end: null };
      expect(await entitlementFor(row, NOW)).toMatchObject({ isPro: false, status: "none" });
    });
  });

  describe("subscription cancelled -> access removed at period end", () => {
    it("subscription.cancelled sets cancel_at_period_end via the lifecycle RPC; status stays active", async () => {
      const periodEnd = iso(NOW.getTime() + 5 * DAY);
      const { handler, db } = makeHandler(lifecycleRpc({ status: "active", cancel_at_period_end: true, grace_period_end: null }));
      const res = await handler(post(subEvent("subscription.cancelled", "evt_cancel_1")));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toMatchObject({ applied: true, status: "active", cancel_at_period_end: true });
      expect(db.rpc.mock.calls[0][1].p_event_type).toBe("subscription.cancelled");

      const row = { status: "active", plan_id: "weekly", current_period_end: periodEnd, grace_period_end: null, cancel_at_period_end: true };
      expect((await entitlementFor(row, NOW)).isPro).toBe(true);
      expect((await entitlementFor(row, new Date(NOW.getTime() + 5 * DAY + 1000))).isPro).toBe(false);
    });

    it("US spelling subscription.canceled takes the same path", async () => {
      const { handler, db } = makeHandler(lifecycleRpc({ status: "active", cancel_at_period_end: true, grace_period_end: null }));
      const res = await handler(post(subEvent("subscription.canceled", "evt_cancel_us_1")));
      expect(res.statusCode).toBe(200);
      expect(db.rpc.mock.calls[0][1].p_event_type).toBe("subscription.canceled");
    });
  });

  describe("webhook replay (same event id twice) -> idempotent", () => {
    it("lifecycle event: second delivery is short-circuited by webhook_events, RPC runs once", async () => {
      const { handler, db } = makeHandler(lifecycleRpc({ status: "active", cancel_at_period_end: true, grace_period_end: null }));
      const first = await handler(post(subEvent("subscription.cancelled", "evt_replay_cancel")));
      const second = await handler(post(subEvent("subscription.cancelled", "evt_replay_cancel")));
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(JSON.parse(second.body)).toMatchObject({ alreadyProcessed: true, eventId: "evt_replay_cancel" });
      expect(db.rpc).toHaveBeenCalledTimes(1);
    });

    it("paid event: handler has NO webhook_events pre-check; it calls the RPC again and relies on already_processed", async () => {
      let calls = 0;
      const { handler, db } = makeHandler(() =>
        ++calls === 1 ? { success: true, already_processed: false, is_pro: true } : { success: true, already_processed: true, is_pro: true }
      );
      await handler(post(activatedEvent("evt_replay_act")));
      const second = await handler(post(activatedEvent("evt_replay_act")));
      expect(second.statusCode).toBe(200);
      expect(JSON.parse(second.body)).toMatchObject({ fulfilled: true, alreadyProcessed: true });
      // Actual behaviour: idempotency for paid cycles lives in the SQL RPC (payment_id match), not the handler.
      expect(db.rpc).toHaveBeenCalledTimes(2);
    });

    // payment.failed no longer takes this generic path (#908 moved it to the record-only incident path), so this
    // pins the path that is left: an event the handler has no rule for is acknowledged, and a duplicate delivery
    // of it is absorbed by the unique event_id rather than failing the second delivery.
    it("an event with no handler rule: duplicate insert error is ignored and both deliveries return 200", async () => {
      const { handler, db } = makeHandler(() => ({ success: true }));
      const ev = { id: "evt_replay_auth", event: "payment.authorized", payload: {} };
      const a = await handler(post(ev));
      const b = await handler(post(ev));
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      // The live route upserts the receipt instead of inserting it: the Netlify handler inserted and let the second
      // delivery's 23505 duplicate-key error through, which the live one never produces. Both deliveries are 200 and
      // the receipt is written twice against the same event id, which is the idempotence this case is about.
      const receipts = db.writes.filter((w) => w.table === "webhook_events" && (w.op === "upsert" || w.op === "insert"));
      expect(receipts).toHaveLength(2);
      expect(receipts[1].error ?? null).toBeNull();
      expect(db.rpc).not.toHaveBeenCalled();
    });

    it("payment.failed replay: the second delivery is short-circuited by the receipt, the incident is recorded once", async () => {
      const { handler, db } = makeHandler(() => ({ success: true }));
      const ev = {
        id: "evt_replay_fail",
        event: "payment.failed",
        payload: { payment: { entity: { id: "pay_REPLAY", subscription_id: "sub_OFFLINE1" } } },
      };
      const a = await handler(post(ev));
      const b = await handler(post(ev));
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      expect(JSON.parse(b.body)).toMatchObject({ received: true, alreadyProcessed: true, eventId: "evt_replay_fail" });
      expect(h.recordFailedEvent).toHaveBeenCalledTimes(1);
      expect(db.writes.filter((w) => w.table === "subscriptions")).toEqual([]);
      expect(db.rpc).not.toHaveBeenCalled();
    });
  });

  it("an unsigned / wrongly signed replay is rejected before any DB access", async () => {
    const { handler, db } = makeHandler(() => ({ success: true }));
    const req = post(activatedEvent());
    const res = await handler({ ...req, headers: { "x-razorpay-signature": "0".repeat(64) } });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe("INVALID_SIGNATURE");
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });
});
