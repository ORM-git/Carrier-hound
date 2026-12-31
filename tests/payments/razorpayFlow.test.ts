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
  const writes: { table: string; op: string; row: any; error: any; data?: any[] | null }[] = [];
  /** Injected failure for delete(), so a cell can prove what the route does when the claim cannot be released. */
  const state: { deleteError: any } = { deleteError: null };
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
      insert: (row: any, options?: { ignoreDuplicates?: boolean }) => {
        // Mirrors the unique event_id constraint AND the atomic claim the route makes: a plain insert of a
        // taken id errors (23505), while `insert(..., { ignoreDuplicates: true }).select("event_id")` is
        // ON CONFLICT DO NOTHING - one row back when the claim was taken, [] when the id was already claimed.
        // A double that answered the same either way would let the claimed-versus-duplicate branch pass
        // without being tested at all, which is the failure this pack exists to avoid.
        const duplicate = table === "webhook_events" && webhookEvents.has(row.event_id);
        const error =
          duplicate && !options?.ignoreDuplicates
            ? { code: "23505", message: "duplicate key value violates unique constraint" }
            : null;
        if (!duplicate && table === "webhook_events") webhookEvents.set(row.event_id, row);
        const result: { data: any[] | null; error: any } = {
          data: error ? null : duplicate ? [] : [{ event_id: row.event_id }],
          error,
        };
        // `data` is recorded with the attempt because it is the only thing that separates a claim from a
        // duplicate: one row back means this delivery took the claim, [] means it lost it. Counting attempts
        // cannot tell those apart, and a cell that counts attempts alone is satisfied by a second delivery that
        // never asked.
        writes.push({ table, op: "insert", row, error, data: result.data });
        // Thenable so `await insert(...)` still reads as { data, error }, and carrying select() because the
        // claim is `insert(...).select("event_id")` and nothing else.
        const inserted: any = {
          select: () => inserted,
          maybeSingle: async () => ({ data: (result.data ?? [])[0] ?? null, error: result.error }),
          then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject),
        };
        return inserted;
      },
      update: (row: any) => (writes.push({ table, op: "update", row, error: null }), chain),
      // The claim is RELEASED with delete().eq() when a delivery fails. Without this the release throws, the claim
      // stays, and the provider's retry is answered as a duplicate of a delivery that failed - a lost grant.
      delete: () => ({
        eq: async (col: string, val: any) => {
          if (state.deleteError) return { data: null, error: state.deleteError };
          if (table === "webhook_events" && col === "event_id") webhookEvents.delete(val);
          return { data: null, error: null };
        },
      }),
    };
    return chain;
  };
  return { client: { from, rpc }, rpc, writes, webhookEvents, state };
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
      // The only write is the delivery's receipt, and the operation is now INSERT, deliberately: the receipt is
      // the atomic claim taken at the top of the handler (ON CONFLICT DO NOTHING), not an upsert written after
      // the fact. An upsert cannot tell the delivery that won the claim from one that arrived late, which is the
      // whole point of the claim. Before #1863 this line read op: "upsert", and this cell is what moved with it.
      expect(db.writes).toEqual([
        {
          table: "webhook_events",
          op: "insert",
          // The exact row: ids, amount and status, and nothing else from the body. This event carries only a payment id
          // and a subscription id, so the rest is null.
          row: {
            event_id: "evt_payfail_1",
            provider: "razorpay",
            event_type: "payment.failed",
            entity_id: "pay_F1",
            order_id: null,
            payment_id: "pay_F1",
            subscription_id: "sub_OFFLINE1",
            amount_paise: null,
            status: null,
          },
          error: null,
          data: [{ event_id: "evt_payfail_1" }],
        },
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

    // THE DEFECT THIS CELL WAS WRITTEN FOR, kept visible: until #1863 a paid event had NO pre-check at all. The
    // handler called the renewal RPC on every delivery and relied on the RPC's payment-id match to absorb the
    // repeat, so two concurrent deliveries both reached the RPC. That is what the atomic claim fixes, and this
    // cell now asserts the claim: the duplicate never reaches the RPC.
    it("paid event: the duplicate is absorbed by the atomic claim, so the RPC runs once (there was no pre-check before #1863)", async () => {
      let calls = 0;
      const { handler, db } = makeHandler(() =>
        ++calls === 1 ? { success: true, already_processed: false, is_pro: true } : { success: true, already_processed: true, is_pro: true }
      );
      await handler(post(activatedEvent("evt_replay_act")));
      const second = await handler(post(activatedEvent("evt_replay_act")));
      expect(second.statusCode).toBe(200);
      // The duplicate is answered from the claim, not from the RPC's already_processed flag.
      expect(JSON.parse(second.body)).toMatchObject({ alreadyProcessed: true, eventId: "evt_replay_act" });
      expect(db.rpc).toHaveBeenCalledTimes(1);
      // Two deliveries, two insert attempts: the first takes the claim, the second is the ON CONFLICT DO NOTHING
      // that discovers it. What separates a claim from a duplicate is the ROW COUNT each attempt returned, not the
      // number of attempts: two is correct here, and one would mean the second delivery never asked.
      const claims = db.writes.filter((w) => w.table === "webhook_events" && w.op === "insert");
      expect(claims).toHaveLength(2);
      expect(claims.filter((w) => (w.data ?? []).length === 1)).toHaveLength(1);
      expect(claims.filter((w) => (w.data ?? []).length === 0)).toHaveLength(1);
      // And the claim state itself, so the pair above is checked against what the table holds as well as against
      // what the route was told.
      expect([...db.webhookEvents.keys()].filter((id) => id === "evt_replay_act")).toHaveLength(1);
    });

    // payment.failed no longer takes this generic path (#908 moved it to the record-only incident path), so this
    // pins the path that is left: an event the handler has no rule for is acknowledged, and a duplicate delivery
    // of it is absorbed by the unique event_id rather than failing the second delivery.
    it("an event with no handler rule: the second insert is refused with 23505 and answered already done, both 200", async () => {
      const { handler, db } = makeHandler(() => ({ success: true }));
      const ev = { id: "evt_replay_auth", event: "payment.authorized", payload: {} };
      const a = await handler(post(ev));
      const b = await handler(post(ev));
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      // The live route inserts the receipt on each delivery. The second insert hits the primary key (23505), and the
      // route reads that as "already done", so Razorpay stops sending the event.
      const receipts = db.writes.filter((w) => w.table === "webhook_events" && (w.op === "upsert" || w.op === "insert"));
      expect(receipts).toHaveLength(2);
      expect(receipts[1].error).toMatchObject({ code: "23505" });
      expect(JSON.parse(b.body)).toMatchObject({ received: true, alreadyProcessed: true, eventId: "evt_replay_auth" });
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

  describe("the webhook_events double behaves like the atomic claim", () => {
    // #3545: the route claims an event with `insert(..., { ignoreDuplicates: true }).select("event_id")`.
    // These two cells keep the double honest, because a double that cannot tell a claim from a duplicate makes
    // the route's claimed-versus-duplicate cells pass without reaching the branch they name.
    it("answers one row for a claim and [] for a duplicate", async () => {
      const db = fakeAdmin(() => ({ success: true }));
      const claim = (id: string) =>
        db.client
          .from("webhook_events")
          .insert({ event_id: id, provider: "razorpay" }, { ignoreDuplicates: true })
          .select("event_id");

      const first = await claim("evt_double_claim");
      expect(first.error).toBeNull();
      expect(first.data).toHaveLength(1);

      const second = await claim("evt_double_claim");
      expect(second.error).toBeNull();
      expect(second.data).toHaveLength(0);
    });

    it("fails if insert() ever stops carrying .select(), which the claim depends on", () => {
      const db = fakeAdmin(() => ({ success: true }));
      const inserted: any = db.client.from("webhook_events").insert({ event_id: "evt_double_shape" });
      expect(typeof inserted.select).toBe("function");
      expect(typeof inserted.then).toBe("function");
      expect(typeof inserted.select().then).toBe("function");
    });
  });

  describe("a failed delivery releases its claim", () => {
    // The half of the atomic claim nothing proved until #3545: the claim must be given back when the delivery fails,
    // or the provider's retry is answered as a duplicate of a failed delivery and the grant is lost for good.
    it("releases the claim, and the provider's retry claims the same event id again and fulfils", async () => {
      let attempt = 0;
      const { handler, db } = makeHandler(() => {
        attempt += 1;
        if (attempt === 1) throw new Error("transient RPC failure");
        return { success: true, already_processed: false, is_pro: true };
      });
      const first = await handler(post(activatedEvent("evt_release_1")));
      // Exactly 500, the handler's own error, not any 5xx: a 503 here would be BILLING_DISABLED, which means the
      // route never ran and this cell would pass without proving a release at all.
      expect(first.statusCode).toBe(500);
      expect(db.webhookEvents.has("evt_release_1")).toBe(false);

      const second = await handler(post(activatedEvent("evt_release_1")));
      expect(second.statusCode).toBe(200);
      expect(db.webhookEvents.has("evt_release_1")).toBe(true);
      expect(db.rpc).toHaveBeenCalledTimes(2);
    });

    it("records the failure when the release itself fails, because the retry will be answered as processed", async () => {
      const { handler, db } = makeHandler(() => {
        throw new Error("transient RPC failure");
      });
      db.state.deleteError = { message: "delete blocked" };
      const res = await handler(post(activatedEvent("evt_release_2")));
      expect(res.statusCode).toBe(500);
      // The claim survives, which is exactly why a failed release has to be visible somewhere other than a log line.
      expect(db.webhookEvents.has("evt_release_2")).toBe(true);
      expect(h.recordFailedEvent).toHaveBeenCalledWith(
        expect.objectContaining({ source: "razorpay_webhook_release_failed" })
      );
    });
  });

});

