// 1 Jan 2027: funnel_events held 1,305 rows and no payment. Each granted payment is now written there as well as sent to
// PostHog, under the same order id and user id. The writes here meet the real table rules, on PostgreSQL (PGlite).
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { capturePaymentEvent, type PaymentEventInput } from "@/lib/analytics/posthogServer";
import { replayFailedEvents } from "@/lib/events/failedEvents";
import { resolvePendingMandates } from "@/lib/billing/pendingMandate";

const read = (f: string) => fs.readFileSync(path.resolve(process.cwd(), f), "utf8");
const USER = "4f635397-cd49-4cae-a237-1405cf21f358";
const ENV = { NEXT_PUBLIC_POSTHOG_KEY: "phc_test_key" };

let db: PGlite;
let lost: any[];
let funnelDown: boolean;
let posthogUp: boolean;
let sent: any[];

const fetchFn = vi.fn(async (_url: any, init: any) => {
  if (!posthogUp) return { ok: false, status: 503 } as Response;
  sent.push(JSON.parse(init.body));
  return { ok: true, status: 200 } as Response;
}) as unknown as typeof fetch;

/** funnel_events is the real table. failed_events keeps what the code under test records. */
const client: any = {
  from: (table: string) => {
    if (table === "funnel_events") {
      return {
        insert: async (row: any) => {
          if (funnelDown) return { error: { code: "57014", message: "statement timeout" } };
          try {
            await db.query(`insert into public.funnel_events (event, user_id, metadata) values ($1, $2, $3)`, [row.event, row.user_id, JSON.stringify(row.metadata)]);
            return { error: null };
          } catch (e: any) {
            return { error: { code: e.code, message: e.message } };
          }
        },
      };
    }
    const q: any = {
      select: () => q, eq: () => q, neq: () => q, in: () => q, lte: () => q, lt: () => q, or: () => q, order: () => q, limit: () => q,
      maybeSingle: async () => ({ data: null, error: null }),
      single: async () => ({ data: { id: "fe-1" }, error: null }),
      then: (ok: any) => Promise.resolve({ data: lost, error: null }).then(ok),
      insert: (row: any) => { lost.push({ id: "fe-1", attempts: 1, status: "pending", ...row }); return q; },
      update: () => ({ eq: async () => ({ error: null }) }),
    };
    return q;
  },
};

const PAYMENT: PaymentEventInput = {
  distinctId: USER, event: "payment_completed", plan: "monthly", kind: "plan", mode: "live", amountPaise: 49900,
  currency: "INR", transactionKey: "order_1", env: ENV, fetchFn, supabaseClient: client,
};
const stored = async () =>
  (await db.query<any>(`select user_id, metadata from public.funnel_events where event = 'payment_completed' order by created_at`)).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users (id uuid primary key); insert into auth.users values ('${USER}');`);
  for (const f of ["20261106e_funnel_events", "20261221b_funnel_events_resume_upload", "20270102e_funnel_events_payment_completed"]) {
    await db.exec(read(`supabase/migrations/${f}.sql`));
  }
}, 60000);

beforeEach(async () => {
  await db.exec(`delete from public.funnel_events`);
  lost = [];
  sent = [];
  funnelDown = false;
  posthogUp = true;
  vi.stubGlobal("fetch", fetchFn);
});

describe("a granted payment", () => {
  it("is in PostHog and in funnel_events under the same order id and user id", async () => {
    expect((await capturePaymentEvent(PAYMENT)).ok).toBe(true);
    const [row] = await stored();
    expect(row).toEqual({
      user_id: USER,
      metadata: { order_id: "order_1", plan: "monthly", payment_kind: "plan", amount_paise: 49900, currency: "INR" },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].distinct_id).toBe(row.user_id);
    expect(sent[0].properties.order_id).toBe(row.metadata.order_id);
  });

  it("is stored once, however often it is reported", async () => {
    await capturePaymentEvent(PAYMENT);
    expect((await capturePaymentEvent(PAYMENT)).ok).toBe(true);
    expect(await stored()).toHaveLength(1);
    expect(lost).toEqual([]);
  });

  it("is stored for each cycle of an auto-renew plan, which all share the mandate as their order id", async () => {
    for (const transactionKey of ["pay_1", "pay_2", "pay_2"]) {
      await capturePaymentEvent({ ...PAYMENT, kind: "renewal", transactionKey, orderId: "sub_1" });
    }
    expect((await stored()).map((r) => [r.metadata.order_id, r.metadata.payment_id])).toEqual([["sub_1", "pay_1"], ["sub_1", "pay_2"]]);
    expect(sent[0].properties).toMatchObject({ order_id: "sub_1", payment_id: "pay_1", $insert_id: "payment_completed:pay_1" });
  });

  it("writes nothing for a test-mode payment or a failed one", async () => {
    await capturePaymentEvent({ ...PAYMENT, mode: "test" });
    await capturePaymentEvent({ ...PAYMENT, event: "payment_failed", reason: "declined" });
    expect(await stored()).toEqual([]);
  });
});

describe("when one of the two is down", () => {
  const replay = () => replayFailedEvents({ supabaseClient: client, cfEnv: ENV, force: true });

  it("the funnel write is recorded, and the replay writes that half alone", async () => {
    funnelDown = true;
    expect(await capturePaymentEvent(PAYMENT)).toMatchObject({ ok: false, code: "funnel_write" });
    expect(lost).toHaveLength(1);
    expect(lost[0].payload.missing).toEqual(["funnel"]);
    funnelDown = false;
    expect((await replay()).replayed).toBe(1);
    expect((await stored()).map((r) => r.metadata.order_id)).toEqual(["order_1"]);
    expect(sent).toHaveLength(1);
  });

  it("the PostHog event is recorded, and the replay sends that half alone with the same order id", async () => {
    posthogUp = false;
    expect(await capturePaymentEvent({ ...PAYMENT, transactionKey: "pay_1", orderId: "sub_1" })).toMatchObject({ ok: false, code: "http_error" });
    expect(lost[0].payload.missing).toEqual(["posthog"]);
    expect(await stored()).toHaveLength(1);
    posthogUp = true;
    expect((await replay()).replayed).toBe(1);
    expect(sent.map((e) => e.properties.order_id)).toEqual(["sub_1"]);
    expect(await stored()).toHaveLength(1);
  });

  it("a payment lost before this change goes to PostHog alone, so no old order is back-filled", async () => {
    lost = [{ id: "fe-0", source: "posthog_capture", event_id: "payment_completed:order_0", attempts: 1, status: "pending",
      payload: { event: "payment_completed", distinct_id: USER, mode: "live", transaction_key: "order_0" } }];
    expect((await replay()).replayed).toBe(1);
    expect(sent).toHaveLength(1);
    expect(await stored()).toEqual([]);
  });
});

describe("a paid mandate found when its reader starts a new checkout", () => {
  const start = (answer: any) => {
    const order = { id: "o1", provider: "razorpay", provider_order_id: "sub_9", plan_code: "monthly", mode: "live", created_at: "2026-12-01T00:00:00Z" };
    const orders: any = { select: () => orders, eq: () => orders, order: () => orders, limit: () => orders, maybeSingle: async () => ({ data: order, error: null }) };
    const gateway = vi.fn(async (url: any) =>
      new Response(JSON.stringify(String(url).includes("/invoices")
        ? { items: [{ status: "paid", payment_id: "pay_9", amount_paid: 49900, currency: "INR", paid_at: 1766000000 }] }
        : { id: "sub_9", status: "active", paid_count: 1 }))) as unknown as typeof fetch;
    return resolvePendingMandates({
      supabaseAdmin: { from: (t: string) => (t === "payment_orders" ? orders : client.from(t)), rpc: async () => ({ data: answer, error: null }) },
      userId: USER, planCode: "quarterly", mode: "live", gateway: { keyId: "k", keySecret: "s", fetchFn: gateway }, env: ENV,
    });
  };

  it("is reported like any other payment", async () => {
    expect(await start({ success: true })).toMatchObject({ kind: "conflict", code: "PENDING_MANDATE_RECONCILED" });
    expect((await stored())[0].metadata).toMatchObject({ order_id: "sub_9", payment_id: "pay_9", payment_kind: "subscription" });
    expect(sent[0].properties.order_id).toBe("sub_9");
  });

  it("is not reported again when the webhook had granted it", async () => {
    await start({ success: true, already_processed: true });
    expect(await stored()).toEqual([]);
    expect(sent).toEqual([]);
  });
});

it("the browser has no way to send it: neither public list names it", () => {
  for (const f of ["src/lib/analytics/funnel.ts", "src/app/api/track/route.ts"]) expect(read(f)).not.toContain("payment_completed");
});
