/**
 * Row 5 remainder: offline payment-flow tests. NO live payment, NO real keys, NO network.
 * Drives the real webhook route (src/app/api/billing/razorpay/webhook/route.ts) through its __testDeps hook
 * with a fake in-memory Supabase (tests/payments/fakeSupabase.ts), then reads access through the real
 * getServerEntitlement (src/lib/billing/serverEntitlement.ts) against the same fake rows.
 * Where behaviour looks questionable the test asserts the ACTUAL behaviour and is marked "OWNER-Q".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fakeSupabase";

let db: FakeDb;

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => db,
}));

import { POST } from "@/app/api/billing/razorpay/webhook/route";
import { getServerEntitlement } from "@/lib/billing/serverEntitlement";

const SECRET = "offline-fake-webhook-secret"; // not a real secret
const T0 = new Date("2026-12-03T06:00:00Z");
const DAY = 86_400_000;
const USER = "user_offline_1";
const SUB = "sub_offline_1";

function env(extra: Record<string, string> = {}) {
  return {
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    NEXT_PUBLIC_AUTORENEW_ENABLED: "true",
    RAZORPAY_WEBHOOK_SECRET: SECRET,
    RAZORPAY_KEY_ID: "rzp_test_OFFLINEFAKE", // fake test-mode prefix only; no key secret -> no gateway calls
    ...extra,
  };
}

async function sign(body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function deliver(event: Record<string, any>, eventId: string, envOverride?: Record<string, string>) {
  const body = JSON.stringify(event);
  const req = new Request("http://localhost/api/billing/razorpay/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-signature": await sign(body), "x-razorpay-event-id": eventId },
    body,
  });
  (req as any).__testDeps = {
    env: envOverride ?? env(),
    getSupabaseAdmin: () => db,
    verifyUserNotBanned: async () => ({ isBlocked: false }),
  };
  const res = await POST(req);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

const subEvent = (event: string, extra: Record<string, any> = {}) => ({
  event,
  created_at: Math.floor(Date.now() / 1000),
  payload: { subscription: { entity: { id: SUB, ...extra } } },
});

const charged = (paymentId: string) => ({
  event: "subscription.activated",
  created_at: Math.floor(Date.now() / 1000),
  payload: {
    subscription: { entity: { id: SUB } },
    payment: { entity: { id: paymentId, subscription_id: SUB, amount: 39900, currency: "INR" } },
  },
});

function seedSubscription(over: Record<string, any> = {}) {
  db.tables.subscriptions.push({
    id: "subrow_1", user_id: USER, provider: "razorpay", subscription_id: SUB, plan_id: "weekly",
    status: "created", current_period_end: null, grace_period_end: null, cancel_at_period_end: false,
    metadata: { mode: "test" }, created_at: "2026-12-01T00:00:00Z", ...over,
  });
}

beforeEach(() => {
  db = new FakeDb();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-fake-service-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://offline.invalid");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network disabled in tests/payments"); }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("subscription activated -> access granted", () => {
  it("grants Pro through fulfil_subscription_renewal and records the event", async () => {
    seedSubscription();
    expect((await getServerEntitlement(USER)).isPro).toBe(false);

    const r = await deliver(charged("pay_1"), "evt_act_1");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ received: true, fulfilled: true, renewed: true, alreadyProcessed: false, testMode: true });
    // OWNER-Q: the response reports isPro only in live mode; in test mode it is always false even after a grant.
    expect(r.json.isPro).toBe(false);
    expect(db.rpcCalls).toEqual([{ name: "fulfil_subscription_renewal", args: {
      p_razorpay_subscription_id: SUB, p_payment_id: "pay_1", p_expected_mode: "test", p_amount_paise: 39900,
      p_event_timestamp: Math.floor(T0.getTime() / 1000) } }]);
    expect(db.tables.webhook_events).toEqual([{ event_id: "evt_act_1", provider: "razorpay", event_type: "subscription.activated" }]);

    const ent = await getServerEntitlement(USER);
    expect(ent).toMatchObject({ isPro: true, status: "active", inGracePeriod: false });
  });

  it("OWNER-Q: with auto-renew off, subscription.activated is acknowledged and ignored (no grant)", async () => {
    seedSubscription();
    const r = await deliver(charged("pay_1"), "evt_act_off", env({ NEXT_PUBLIC_AUTORENEW_ENABLED: "false" }));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ignored: true, reason: "AUTORENEW_DISABLED" });
    expect(db.rpcCalls).toEqual([]);
    expect(db.tables.webhook_events).toEqual([]); // not even recorded
    expect((await getServerEntitlement(USER)).isPro).toBe(false);
  });

  it("rejects an activation without a payment id (400, no grant)", async () => {
    seedSubscription();
    const r = await deliver(subEvent("subscription.activated"), "evt_act_nopay");
    expect(r.status).toBe(400);
    expect(r.json.code).toBe("MISSING_PAYMENT_ID");
    expect(db.rpcCalls).toEqual([]);
  });
});

describe("payment failed -> grace / denied per current code", () => {
  beforeEach(() => {
    seedSubscription({ status: "active", current_period_end: new Date(T0.getTime() + 3 * DAY).toISOString() });
  });

  it("OWNER-Q: payment.failed is recorded and ignored; access is unchanged (no grace, no denial)", async () => {
    const r = await deliver({ event: "payment.failed", payload: { payment: { entity: { id: "pay_f1", subscription_id: SUB } } } }, "evt_pf_1");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ received: true, ignored: true, event: "payment.failed" });
    expect(db.rpcCalls).toEqual([]);
    expect(db.sub(SUB)).toMatchObject({ status: "active", grace_period_end: null });
    expect(await getServerEntitlement(USER)).toMatchObject({ isPro: true, status: "active" });
  });

  it("subscription.pending -> in_grace_period for 7 days, Pro kept, then lost after grace end", async () => {
    const r = await deliver(subEvent("subscription.pending"), "evt_pend_1");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ applied: true, status: "in_grace_period" });
    expect(await getServerEntitlement(USER)).toMatchObject({ isPro: true, status: "in_grace_period", inGracePeriod: true, graceDaysLeft: 7 });

    vi.setSystemTime(new Date(T0.getTime() + 7 * DAY + 1000));
    expect(await getServerEntitlement(USER)).toMatchObject({ isPro: false, status: "none" });
  });

  it("OWNER-Q: subscription.halted -> past_due with no grace: access denied immediately, even inside the paid period", async () => {
    const r = await deliver(subEvent("subscription.halted"), "evt_halt_1");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ applied: true, status: "past_due", grace_period_end: null });
    expect(new Date(db.sub(SUB)!.current_period_end) > T0).toBe(true);
    expect(await getServerEntitlement(USER)).toMatchObject({ isPro: false });
  });
});

describe("cancelled -> access removed at period end", () => {
  it("keeps Pro until current_period_end, then removes it", async () => {
    const periodEnd = new Date(T0.getTime() + 2 * DAY);
    seedSubscription({ status: "active", current_period_end: periodEnd.toISOString() });

    const r = await deliver(subEvent("subscription.cancelled"), "evt_cancel_1");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ applied: true, cancel_at_period_end: true, status: "active" });
    expect(await getServerEntitlement(USER)).toMatchObject({ isPro: true, status: "active" });

    vi.setSystemTime(new Date(periodEnd.getTime() + 1000));
    expect(await getServerEntitlement(USER)).toMatchObject({ isPro: false, status: "none" });
  });

  it("an unbound mandate's cancel is ignored (200) and changes nothing", async () => {
    seedSubscription({ status: "active", current_period_end: new Date(T0.getTime() + DAY).toISOString() });
    const r = await deliver({ ...subEvent("subscription.cancelled"), payload: { subscription: { entity: { id: "sub_other" } } } }, "evt_cancel_other");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ignored: true, reason: "UNBOUND_MANDATE" });
    expect(db.sub(SUB)!.cancel_at_period_end).toBe(false);
  });
});

describe("webhook replay (same event id twice) -> idempotent", () => {
  it("lifecycle event: second delivery short-circuits on webhook_events, RPC runs once", async () => {
    seedSubscription({ status: "active", current_period_end: new Date(T0.getTime() + DAY).toISOString() });
    const ev = subEvent("subscription.cancelled");
    const a = await deliver(ev, "evt_dup_c");
    const b = await deliver(ev, "evt_dup_c");
    expect(a.json.applied).toBe(true);
    expect(b.status).toBe(200);
    expect(b.json).toMatchObject({ received: true, alreadyProcessed: true });
    expect(db.rpcCalls.filter((c) => c.name === "handle_subscription_lifecycle_event")).toHaveLength(1);
    expect(db.tables.webhook_events).toHaveLength(1);
  });

  it("OWNER-Q: paid event has no webhook_events pre-check; replay calls the RPC again and relies on its payment-id guard", async () => {
    seedSubscription();
    const a = await deliver(charged("pay_dup"), "evt_dup_a");
    const endAfterFirst = db.sub(SUB)!.current_period_end;
    const b = await deliver(charged("pay_dup"), "evt_dup_a");
    expect(a.json.alreadyProcessed).toBe(false);
    expect(b.status).toBe(200);
    expect(b.json).toMatchObject({ fulfilled: true, alreadyProcessed: true });
    expect(db.rpcCalls.filter((c) => c.name === "fulfil_subscription_renewal")).toHaveLength(2);
    expect(db.sub(SUB)!.current_period_end).toBe(endAfterFirst); // no double credit (per the RPC model)
    expect(db.tables.webhook_events).toHaveLength(1);
  });

  it("non-fulfilment event (payment.failed) replayed: upserted once, 200 both times", async () => {
    const ev = { event: "payment.failed", payload: { payment: { entity: { id: "pay_f2" } } } };
    expect((await deliver(ev, "evt_dup_pf")).status).toBe(200);
    expect((await deliver(ev, "evt_dup_pf")).status).toBe(200);
    expect(db.tables.webhook_events).toHaveLength(1);
  });

  it("a bad signature is rejected before any state is read", async () => {
    const body = JSON.stringify(subEvent("subscription.cancelled"));
    const req = new Request("http://localhost/api/billing/razorpay/webhook", {
      method: "POST", headers: { "x-razorpay-signature": "00".repeat(32), "x-razorpay-event-id": "evt_bad" }, body,
    });
    (req as any).__testDeps = { env: env(), getSupabaseAdmin: () => db };
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(db.rpcCalls).toEqual([]);
    expect(db.tables.webhook_events).toEqual([]);
  });
});
