import crypto from "crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recorded = vi.hoisted(() => ({ rows: [] as any[] }));
vi.mock("@/lib/events/failedEvents", () => ({ recordFailedEvent: vi.fn(async (row: any) => (recorded.rows.push(row), { ok: true })) }));
vi.mock("@/lib/analytics/posthogServer", () => ({ capturePaymentEvent: vi.fn(async () => true), paymentPersonProperties: () => ({}) }));

import { POST } from "@/app/api/billing/razorpay/webhook/route";
import { webhookEventDetails } from "@/lib/billing/paymentIncident";

const SECRET = "whsec_event_details_test";
const originalEnv = { ...process.env };
const PRIVATE = { email: "buyer@example.com", contact: "+919800000000", vpa: "buyer@upi", card: { name: "A Buyer", last4: "1111" }, description: "for my son", notes: { user_id: "user-1", address: "12 Road" } };
const payment = { id: "pay_1", order_id: "order_1", amount: 49900, currency: "INR", status: "captured", ...PRIVATE };
const body = (event: string, entities: Record<string, object>) => ({ event, payload: Object.fromEntries(Object.entries(entities).map(([k, entity]) => [k, { entity }])) });

async function deliver(event: object, admin: any) {
  const raw = JSON.stringify(event);
  const signature = crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
  const req = new Request("http://localhost:3000/api/billing/razorpay/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-event-id": "evt_1", "x-razorpay-signature": signature },
    body: raw,
  });
  (req as any).__testDeps = { getSupabaseAdmin: () => admin, verifyUserNotBanned: async () => ({ isBlocked: false }) };
  return (await POST(req)).status;
}

/** Keeps every row the route tries to insert, and answers like a database with the migration or without it. */
function database(hasColumns: boolean) {
  const tried: any[] = [];
  const answer = (row: any) => {
    tried.push(row);
    return "order_id" in row && !hasColumns
      ? { data: null, error: { code: "PGRST204", message: "Could not find the 'amount_paise' column of 'webhook_events' in the schema cache" } }
      : { data: [{ event_id: row.event_id }], error: null };
  };
  return { tried, admin: { from: () => ({ insert: (row: any) => ({ select: async () => answer(row) }) }) } };
}

beforeEach(() => {
  recorded.rows = [];
  Object.assign(process.env, {
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    RAZORPAY_WEBHOOK_SECRET: SECRET,
    NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_live_eventDetailsTest",
    RAZORPAY_KEY_SECRET: "event_details_key_secret",
  });
});
afterEach(() => {
  process.env = { ...originalEnv };
});

const none = { entity_id: null, order_id: null, payment_id: null, subscription_id: null, amount_paise: null, status: null };
const paid = { ...none, entity_id: "pay_1", order_id: "order_1", payment_id: "pay_1", amount_paise: 49900, status: "captured" };

describe("what a webhook receipt keeps", () => {
  it.each([
    ["payment.captured", { payment }, paid],
    ["order.paid", { payment, order: { id: "order_1", amount: 49900, status: "paid" } }, { ...paid, entity_id: "order_1", status: "paid" }],
    ["refund.processed", { payment, refund: { id: "rfnd_1", payment_id: "pay_1", amount: 10000, status: "processed" } }, { ...paid, entity_id: "rfnd_1", amount_paise: 10000, status: "processed" }],
    ["payment.dispute.created", { payment, dispute: { id: "disp_1", payment_id: "pay_1", amount: 30000, status: "open" } }, { ...paid, entity_id: "disp_1", amount_paise: 30000, status: "open" }],
    ["subscription.charged", { payment, subscription: { id: "sub_1", status: "active" } }, { ...paid, entity_id: "sub_1", subscription_id: "sub_1", status: "active" }],
    ["subscription.cancelled", { subscription: { id: "sub_1", status: "cancelled" } }, { ...none, entity_id: "sub_1", subscription_id: "sub_1", status: "cancelled" }],
    ["account.updated", {}, none],
    ["payment.failed", { payment: { id: "buyer@example.com", amount: "49900", status: "free text here" } }, none],
  ] as Array<[string, Record<string, object>, object]>)("%s", (event, entities, want) => {
    expect(webhookEventDetails(event, body(event, entities))).toEqual(want);
  });

  it("the live route writes them with the receipt, and nothing about the buyer", async () => {
    const { admin, tried } = database(true);
    expect(await deliver(body("invoice.paid", { payment }), admin)).toBe(200);
    expect(tried).toEqual([{ ...paid, event_id: "evt_1", provider: "razorpay", event_type: "invoice.paid" }]);
  });

  it("before the migration the receipt is written without them, and the delivery is not refused", async () => {
    const { admin, tried } = database(false);
    expect(await deliver(body("invoice.paid", { payment }), admin)).toBe(200);
    expect(tried[1]).toEqual({ event_id: "evt_1", provider: "razorpay", event_type: "invoice.paid" });
  });

  it("a crash keeps what a replay needs, never the body", async () => {
    const broken = {
      from: () => {
        throw new Error("connection lost");
      },
    };
    expect(await deliver(body("payment.captured", { payment }), broken)).toBe(500);
    expect(recorded.rows[0].payload).toEqual({ ...paid, event: "payment.captured", user_id: "user-1" });
  });

  it("the migration runs twice, keeps old receipts and takes the row the route writes", async () => {
    const db = new PGlite();
    await db.exec(`CREATE TABLE public.webhook_events (event_id text PRIMARY KEY, provider text NOT NULL, event_type text, processed_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO public.webhook_events VALUES ('evt_old', 'razorpay', 'order.paid');`);
    const migration = readFileSync("supabase/migrations/20261231a_webhook_event_details.sql", "utf8");
    await db.exec(migration);
    await db.exec(migration);
    const { admin, tried } = database(true);
    await deliver(body("invoice.paid", { payment }), admin);
    const names = Object.keys(tried[0]);
    await db.query(`INSERT INTO public.webhook_events (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(tried[0]));
    const { rows } = await db.query("SELECT event_id, order_id, amount_paise FROM public.webhook_events ORDER BY event_id");
    expect(rows).toEqual([
      { event_id: "evt_1", order_id: "order_1", amount_paise: 49900 },
      { event_id: "evt_old", order_id: null, amount_paise: null },
    ]);
    await db.close();
  }, 30_000);
});
