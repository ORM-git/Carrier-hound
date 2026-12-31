import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/events/failedEvents", () => ({ recordFailedEvent: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/analytics/posthogServer", () => ({ capturePaymentEvent: vi.fn(async () => true), paymentPersonProperties: () => ({}) }));

import { POST } from "@/app/api/billing/razorpay/webhook/route";

const SECRET = "whsec_repeat_delivery_test";
const originalEnv = { ...process.env };

/**
 * The real database client over a stand-in PostgREST, because the fault was in what the client really sends: a
 * hand-written double of `insert` answered a repeat with an empty row set, and the live database answers it with 409.
 */
function database(order: { status: string } | null = null) {
  const claims = new Set<string>();
  const calls: string[] = [];
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const client = createClient("https://db.invalid", "key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const target = url.pathname.replace("/rest/v1/", "");
        calls.push(`${init?.method ?? "GET"} ${target}`);
        if (target === "webhook_events" && init?.method === "POST") {
          const row = JSON.parse(String(init.body));
          if (!claims.has(row.event_id)) return claims.add(row.event_id), reply([{ event_id: row.event_id }], 201);
          const ignores = new Headers(init.headers).get("prefer")?.includes("resolution=ignore-duplicates");
          return ignores ? reply([], 201) : reply({ code: "23505", message: 'duplicate key value violates unique constraint "webhook_events_pkey"' }, 409);
        }
        if (target === "webhook_events" && init?.method === "DELETE") return claims.delete(url.searchParams.get("event_id")!.replace("eq.", "")), new Response(null, { status: 204 });
        if (target === "payment_orders") {
          const row = order && { id: "po_1", provider: "razorpay", mode: "live", provider_order_id: "order_1", user_id: "user_1", plan_code: "pro_monthly", amount_paise: 47900, ...order };
          return reply(new Headers(init?.headers).get("accept")?.includes("pgrst.object") ? row : row ? [row] : []);
        }
        if (target === "rpc/fulfil_payment_order") return reply({ success: true });
        return reply([]);
      },
    },
  });
  return { client, claims, calls };
}

async function deliver(db: ReturnType<typeof database>, body: object) {
  const raw = JSON.stringify(body);
  const signature = crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
  const req = new Request("http://localhost:3000/api/billing/razorpay/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-signature": signature, "x-razorpay-event-id": "evt_1" },
    body: raw,
  });
  (req as any).__testDeps = {
    getSupabaseAdmin: () => db.client,
    verifyUserNotBanned: async () => ({ isBlocked: false }),
    fetchFn: async () => {
      throw new Error("network is not allowed in this pack");
    },
  };
  const res = await POST(req);
  return { status: res.status, body: await res.json() };
}

const payment = { id: "pay_1", order_id: "order_1", amount: 47900, currency: "INR", status: "captured", captured: true };
const captured = { event: "payment.captured", payload: { payment: { entity: payment } } };
const failed = { event: "payment.failed", payload: { payment: { entity: { ...payment, status: "failed", captured: false } } } };

beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    RAZORPAY_WEBHOOK_SECRET: SECRET,
    NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_live_repeatDeliveryTest",
    RAZORPAY_KEY_SECRET: "repeat_delivery_key_secret",
  });
});
afterEach(() => {
  process.env = { ...originalEnv };
});

describe("Razorpay delivers one event twice", () => {
  it("the second delivery is answered as done, so Razorpay stops sending it", async () => {
    const db = database();
    expect((await deliver(db, failed)).status).toBe(200);
    expect(await deliver(db, failed)).toEqual({ status: 200, body: { received: true, alreadyProcessed: true, eventId: "evt_1", event: "payment.failed" } });
    expect([...db.claims]).toEqual(["evt_1"]);
  });

  it("a payment whose first delivery died before the grant is granted by the second", async () => {
    const db = database({ status: "created" });
    db.claims.add("evt_1");
    expect((await deliver(db, captured)).status).toBe(200);
    expect(db.calls).toContain("POST rpc/fulfil_payment_order");
  });

  it("a payment that is already granted is not granted again", async () => {
    const db = database({ status: "paid" });
    db.claims.add("evt_1");
    expect((await deliver(db, captured)).body).toMatchObject({ received: true, alreadyProcessed: true });
    expect(db.calls).not.toContain("POST rpc/fulfil_payment_order");
  });

  it("any other database error still asks Razorpay to send the event again", async () => {
    const down: any = { from: () => ({ insert: () => ({ select: async () => ({ data: null, error: { code: "57014", message: "statement timeout" } }) }) }) };
    expect((await deliver({ client: down } as any, failed)).status).toBe(500);
  });
});
