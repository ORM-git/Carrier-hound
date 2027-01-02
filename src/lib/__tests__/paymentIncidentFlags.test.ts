/**
 * Record-only Razorpay provider incident flags (refund / dispute / payment.failed) and their admin read path.
 * Real webhook handler + real recordFailedEvent/replayFailedEvents + real GET /api/admin/replay over an in-memory
 * store. Mocks only: no DB, no network, no Razorpay.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import * as fs from "fs";
import * as path from "path";

const adminAuth = vi.hoisted(() => ({ isAdmin: true, client: null as any }));
vi.mock("@/lib/admin/auth", async (orig) => ({
  ...(await orig<any>()),
  verifyAdminSession: async () => ({ isAdmin: adminAuth.isAdmin }),
  getSupabaseAdmin: () => adminAuth.client,
}));

import { POST as liveWebhookPost } from "@/app/api/billing/razorpay/webhook/route";
import { replayFailedEvents, recordFailedEvent } from "@/lib/events/failedEvents";
import { GET as adminGet } from "@/app/api/admin/replay/route";

const SECRET = "whsec_incident_fixture";
const KEY_SECRET = "rzp_test_incident_key_secret";
const PII = ["payer@example.com", "+919999999999", "Fixture Payer", "4111", "fixture@upi", "HDFC", "order note text", "acq_rrn_123"];
// The live route, not the retired Netlify function: production is Cloudflare Pages, and the Netlify host serves the
// static export only (every function path 404s there), so this pack tests the handler that actually answers.
const WEBHOOK_FILE = path.join(__dirname, "..", "..", "..", "src", "app", "api", "billing", "razorpay", "webhook", "route.ts");
const FAILED_EVENTS_FILE = path.join(__dirname, "..", "events", "failedEvents.ts");

// ---------- in-memory store: honours filters and selected columns, records every write by table ----------
function makeStore(seed: { orders?: any[] } = {}) {
  const tables: Record<string, any[]> = {
    failed_events: [], webhook_events: [], payment_orders: seed.orders ?? [], subscriptions: [], user_addon_credits: [],
  };
  const writes: Array<[string, string]> = [];
  const failNext: Record<string, boolean> = {};
  let seq = 0;
  function from(table: string) {
    const rows = tables[table];
    if (!rows) throw new Error(`unexpected table ${table}`);
    const filters: Array<(r: any) => boolean> = [];
    let cols: string[] | null = null, upd: any = null, orderCol: string | null = null, desc = false, lim: number | null = null;
    const match = () => rows.filter((r) => filters.every((f) => f(r)));
    const project = (r: any) => (cols ? Object.fromEntries(cols.map((c) => [c, r[c]])) : { ...r });
    const run = () => {
      let out = match();
      if (orderCol) out = [...out].sort((a, b) => (a[orderCol!] < b[orderCol!] ? -1 : 1) * (desc ? -1 : 1));
      if (lim != null) out = out.slice(0, lim);
      return out.map(project);
    };
    const b: any = {
      select: (c?: string) => ((cols = c && c !== "*" ? c.split(",").map((x) => x.trim()) : null), b),
      eq: (c: string, v: any) => (filters.push((r) => r[c] === v), b),
      neq: (c: string, v: any) => (filters.push((r) => r[c] !== v), b),
      in: (c: string, v: any[]) => (filters.push((r) => v.includes(r[c])), b),
      lte: (c: string, v: any) => (filters.push((r) => r[c] <= v), b),
      order: (c: string, o?: any) => ((orderCol = c), (desc = o?.ascending === false), b),
      limit: (n: number) => ((lim = n), b),
      update: (u: any) => (writes.push([table, "update"]), (upd = u), b),
      insert: (obj: any) => {
        writes.push([table, "insert"]);
        if (failNext[table]) {
          const failure = { data: null, error: { message: "fixture insert failure" } };
          const pending: any = Promise.resolve(failure);
          pending.maybeSingle = async () => failure;
          return { select: () => pending, then: (r: any) => r(failure) };
        }
        const row = { ...obj, id: `${table}_${++seq}` };
        rows.push(row);
        // insert ... on conflict (event_id) do nothing returning event_id: the claim reads the returned row set,
        // so select() must be awaitable AND still offer maybeSingle() for the plain write paths.
        const claimed = rows.some((r) => r !== row && obj?.event_id !== undefined && r.event_id === obj.event_id);
        const result = claimed ? { data: [], error: null } : { data: [{ event_id: row.event_id ?? row.id }], error: null };
        const pending: any = Promise.resolve(result);
        pending.maybeSingle = async () => ({ data: { id: row.id }, error: null });
        return { select: () => pending, then: (r: any) => r({ error: null }) };
      },
      delete: () => {
        writes.push([table, "delete"]);
        const del: any = {
          eq: (c: string, v: any) => {
            for (let i = rows.length - 1; i >= 0; i--) if (rows[i][c] === v) rows.splice(i, 1);
            return del;
          },
          then: (r: any) => r({ data: null, error: null }),
        };
        return del;
      },
      upsert: async (obj: any) => {
        writes.push([table, "upsert"]);
        if (!rows.some((r) => r.event_id === obj.event_id)) rows.push({ ...obj });
        return { error: null };
      },
      maybeSingle: async () => ({ data: match().map(project)[0] ?? null, error: null }),
      then: (resolve: any) => {
        if (upd) { for (const m of match()) Object.assign(m, upd); return Promise.resolve({ data: null, error: null }).then(resolve); }
        return Promise.resolve({ data: run(), error: null }).then(resolve);
      },
    };
    return b;
  }
  const rpc = vi.fn(async () => ({ data: { success: true }, error: null }));
  return { client: { from, rpc }, tables, writes, failNext, rpc };
}

const order = (over: Record<string, any> = {}) => ({
  id: "po-1", user_id: "u1", provider: "razorpay", mode: "test", provider_order_id: "order_1", status: "paid",
  plan_code: "monthly", amount_paise: 49900, currency: "INR", ...over,
});
// Razorpay-shaped payment entity with every PII field the docs show.
const payment = (over: Record<string, any> = {}) => ({
  id: "pay_1", entity: "payment", amount: 49900, currency: "INR", status: "captured", order_id: "order_1", captured: true,
  method: "card", email: PII[0], contact: PII[1], card: { name: PII[2], last4: PII[3], network: "Visa" }, vpa: PII[4],
  bank: PII[5], notes: { comment: PII[6], user_id: "attacker-chosen" }, acquirer_data: { rrn: PII[7] },
  description: `Paid by ${PII[2]}`, error_code: null, error_reason: null, ...over,
});
const bodies: Record<string, (o?: any) => any> = {
  "payment.failed": (o = {}) => ({ event: "payment.failed", contains: ["payment"], payload: { payment: { entity: payment({ status: "failed", captured: false, error_code: "BAD_REQUEST_ERROR", error_reason: "payment_failed", error_description: `Declined for ${PII[0]}`, ...o }) } } }),
  "refund.processed": (o = {}) => ({ event: "refund.processed", contains: ["refund", "payment"], payload: { refund: { entity: { id: "rfnd_1", entity: "refund", amount: 49900, currency: "INR", payment_id: "pay_1", status: "processed", speed_processed: "normal", notes: { comment: PII[6] }, acquirer_data: { arn: PII[7] }, ...o } }, payment: { entity: payment() } } }),
  "payment.dispute.created": (o = {}) => ({ event: "payment.dispute.created", contains: ["payment", "dispute"], payload: { payment: { entity: payment() }, dispute: { entity: { id: "disp_1", entity: "dispute", payment_id: "pay_1", amount: 49900, currency: "INR", reason_code: "goods_or_services_not_received_or_partially_received", status: "open", phase: "chargeback", evidence: { summary: `Customer ${PII[2]}` }, ...o } } } }),
};

/**
 * The Netlify handler took an event object and returned { statusCode, body }. The live route takes a Request and
 * returns a Response. This adapts the route to the shape every case below already uses, so the cases and their
 * assertions did not move - only the subject did.
 */
function liveHandler(store: ReturnType<typeof makeStore>, post: any = liveWebhookPost) {
  return async (event: any) => {
    const req = new Request("http://localhost:3000/api/billing/razorpay/webhook", {
      method: "POST",
      headers: event.headers,
      body: event.body,
    });
    (req as any).__testDeps = {
      getSupabaseAdmin: () => store.client,
      verifyUserNotBanned: async () => ({ isBlocked: false }),
      fetchFn: async () => {
        throw new Error("network is not allowed in this pack");
      },
    };
    const res = await post(req);
    return { statusCode: res.status, body: await res.text() };
  };
}

function deliver(handler: any, body: any, { eventId = "evt_1", sig }: { eventId?: string; sig?: string } = {}) {
  const raw = JSON.stringify(body);
  const signature = sig ?? crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
  return handler({ httpMethod: "POST", headers: { "x-razorpay-signature": signature, "x-razorpay-event-id": eventId }, body: raw });
}

let logs: string[];
const originalEnv = { ...process.env };
beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_BILLING_ENABLED: "true", RAZORPAY_WEBHOOK_SECRET: SECRET,
    NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_incident_key", RAZORPAY_KEY_SECRET: KEY_SECRET,
  });
  logs = [];
  for (const m of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: any[]) => void logs.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")));
  }
  adminAuth.isAdmin = true;
});
afterEach(() => {
  process.env = { ...originalEnv };
  vi.restoreAllMocks();
});

const noPii = (text: string) => { for (const p of [...PII, SECRET, KEY_SECRET, "attacker-chosen"]) expect(text).not.toContain(p); };
const onlyIncidentWrites = (writes: Array<[string, string]>) =>
  expect(writes.filter(([t]) => t !== "failed_events" && t !== "webhook_events")).toEqual([]);

// Shared by the real handler and the mutant negative controls.
async function assertSanitizedIncident(handler: any, store: ReturnType<typeof makeStore>, type: string) {
  const res = await deliver(handler, bodies[type]());
  expect(res.statusCode).toBe(200);
  expect(store.tables.failed_events).toHaveLength(1);
  const row = store.tables.failed_events[0];
  expect(row.source).toBe("razorpay_payment_incident");
  noPii(JSON.stringify(row) + logs.join("\n"));
  return row;
}

describe("webhook: verified provider incidents become one sanitized record-only row", () => {
  it.each(Object.keys(bodies))("%s", async (type) => {
    const store = makeStore({ orders: [order()] });
    const row = await assertSanitizedIncident(liveHandler(store), store, type);
    expect(Object.keys(row.payload).sort()).toEqual([
      "amount", "captured", "currency", "dispute_id", "event", "mode", "payment_order_id", "provider_event_id",
      "provider_order_id", "provider_payment_id", "reason_code", "refund_id", "status",
    ]);
    expect(row.payload).toMatchObject({ event: type, provider_event_id: "evt_1", provider_order_id: "order_1", provider_payment_id: "pay_1", amount: 49900, currency: "INR", mode: "test", payment_order_id: "po-1" });
    expect(row.error).toContain("record-only");
    expect(store.tables.webhook_events.map((r) => r.event_id)).toEqual(["evt_1"]);
    onlyIncidentWrites(store.writes);
    expect(store.rpc).not.toHaveBeenCalled();
    expect(store.tables.payment_orders[0].status).toBe("paid");
  });

  it("refund/dispute/failed summaries carry the right ids, status, reason and captured flag", async () => {
    const store = makeStore({ orders: [order()] });
    const handler = liveHandler(store);
    const list1 = Object.keys(bodies); for (let i = 0; i < list1.length; i++) { const type = list1[i]; await deliver(handler, bodies[type](), { eventId: `evt_${i}` }); }
    const byEvent = Object.fromEntries(store.tables.failed_events.map((r) => [r.payload.event, r]));
    expect(byEvent["payment.failed"].payload).toMatchObject({ status: "failed", reason_code: "payment_failed", captured: false, refund_id: null, dispute_id: null });
    expect(byEvent["payment.failed"].event_id).toBe("payment.failed:pay_1");
    expect(byEvent["refund.processed"].payload).toMatchObject({ refund_id: "rfnd_1", status: "processed", reason_code: null, captured: true });
    expect(byEvent["refund.processed"].event_id).toBe("refund.processed:rfnd_1");
    expect(byEvent["payment.dispute.created"].payload).toMatchObject({ dispute_id: "disp_1", status: "open", reason_code: "goods_or_services_not_received_or_partially_received" });
  });

  it("uncaptured auto-refund keeps captured=false", async () => {
    const store = makeStore({ orders: [order({ status: "created" })] });
    const body = bodies["refund.processed"]();
    body.payload.payment.entity = payment({ status: "refunded", captured: false });
    await deliver(liveHandler(store), body);
    expect(store.tables.failed_events[0].payload.captured).toBe(false);
    expect(store.tables.failed_events[0].error).toContain("captured=false");
  });

  it("unknown order still gets an incident, with no order match and no guessed user", async () => {
    const store = makeStore();
    await deliver(liveHandler(store), bodies["payment.dispute.created"]());
    const row = store.tables.failed_events[0];
    expect(row.payload.payment_order_id).toBeNull();
    expect(JSON.stringify(row)).not.toMatch(/user_id|u1/);
  });

  it.each([
    ["invalid signature", () => ({ sig: "0".repeat(64) }), bodies["refund.processed"]()],
    ["missing refund entity", () => ({}), { event: "refund.processed", payload: { payment: { entity: payment() } } }],
    ["refund entity without id", () => ({}), bodies["refund.processed"]({ id: "" })],
    ["dispute entity not an object", () => ({}), { event: "payment.dispute.lost", payload: { dispute: { entity: "x" } } }],
    ["no payload at all", () => ({}), { event: "payment.failed" }],
  ])("%s: 400, no incident, no dedupe receipt", async (_n, opts, body) => {
    const store = makeStore({ orders: [order()] });
    const res = await deliver(liveHandler(store), body, opts());
    expect(res.statusCode).toBe(400);
    expect(store.tables.failed_events).toEqual([]);
    expect(store.tables.webhook_events).toEqual([]);
  });

  it("wrong mode (live order, test keys): 400, no incident", async () => {
    const store = makeStore({ orders: [order({ mode: "live" })] });
    const res = await deliver(liveHandler(store), bodies["refund.processed"]());
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe("MODE_MISMATCH");
    expect(store.tables.failed_events).toEqual([]);
    expect(store.tables.webhook_events).toEqual([]);
  });

  it("billing disabled: 503 before any recording", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "false";
    const store = makeStore({ orders: [order()] });
    expect((await deliver(liveHandler(store), bodies["payment.failed"]())).statusCode).toBe(503);
    expect(store.writes).toEqual([]);
  });

  it("recording failure: 500 and no webhook_events dedupe row, so Razorpay retries; retry then records", async () => {
    const store = makeStore({ orders: [order()] });
    const handler = liveHandler(store);
    store.failNext.failed_events = true;
    const res = await deliver(handler, bodies["refund.processed"]());
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body).code).toBe("INCIDENT_RECORD_FAILED");
    expect(store.tables.webhook_events).toEqual([]);
    expect(store.tables.failed_events).toEqual([]);
    noPii(res.body + logs.join("\n"));
    store.failNext.failed_events = false;
    expect((await deliver(handler, bodies["refund.processed"]())).statusCode).toBe(200);
    expect(store.tables.failed_events).toHaveLength(1);
    expect(store.tables.webhook_events).toHaveLength(1);
  });

  it("duplicate delivery: 200 alreadyProcessed and no duplicate incident", async () => {
    const store = makeStore({ orders: [order()] });
    const handler = liveHandler(store);
    await deliver(handler, bodies["payment.dispute.created"]());
    const first = { ...store.tables.failed_events[0] };
    const res = await deliver(handler, bodies["payment.dispute.created"]());
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).alreadyProcessed).toBe(true);
    expect(store.tables.failed_events).toEqual([first]);
  });

  it("a new delivery of the same provider entity refreshes the one incident, never dead-letters it", async () => {
    const store = makeStore({ orders: [order()] });
    const handler = liveHandler(store);
    for (let i = 0; i < 6; i++) await deliver(handler, bodies["payment.failed"](), { eventId: `evt_retry_${i}` });
    expect(store.tables.failed_events).toHaveLength(1);
    expect(store.tables.failed_events[0]).toMatchObject({ status: "pending", attempts: 1 });
    expect(store.tables.failed_events[0].payload.provider_event_id).toBe("evt_retry_5");
  });

  it("payment.failed leaves the order retryable: a later payment.captured still fulfils it", async () => {
    const store = makeStore({ orders: [order({ status: "created" })] });
    const handler = liveHandler(store);
    await deliver(handler, bodies["payment.failed"](), { eventId: "evt_failed" });
    expect(store.tables.payment_orders[0].status).toBe("created");
    onlyIncidentWrites(store.writes);
    // The live route enforces something the Netlify handler did not: the payment's notes.user_id must match the
    // order's user, or it answers 400 USER_MISMATCH. The shared fixture deliberately carries "attacker-chosen" notes to
    // prove the incident sanitiser never stores them, so this case states the matching user explicitly.
    const captured = {
      event: "payment.captured",
      payload: { payment: { entity: payment({ notes: { comment: PII[6], user_id: "u1" } }) } },
    };
    const res = await deliver(handler, captured, { eventId: "evt_captured" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).fulfilled).toBe(true);
    expect(store.rpc).toHaveBeenCalledWith("fulfil_payment_order", expect.objectContaining({ p_provider_order_id: "order_1" }));
  });

  it("refund and dispute events change no order, subscription, credit or access row and call no RPC", async () => {
    const store = makeStore({ orders: [order()] });
    const handler = liveHandler(store);
    const list2 = ["refund.created", "refund.processed", "refund.failed", "refund.speed_changed"]; for (let i = 0; i < list2.length; i++) { const type = list2[i];
      const b = bodies["refund.processed"]({ status: type.split(".")[1] }); b.event = type;
      expect((await deliver(handler, b, { eventId: `evt_r${i}` })).statusCode).toBe(200);
    }
    const list3 = ["created", "won", "lost", "closed", "under_review", "action_required"]; for (let i = 0; i < list3.length; i++) { const type = list3[i];
      const b = bodies["payment.dispute.created"](); b.event = `payment.dispute.${type}`;
      expect((await deliver(handler, b, { eventId: `evt_d${i}` })).statusCode).toBe(200);
    }
    expect(store.tables.failed_events).toHaveLength(10);
    onlyIncidentWrites(store.writes);
    expect(store.rpc).not.toHaveBeenCalled();
    expect(store.tables.payment_orders).toEqual([order()]);
  });
});

describe("replay: razorpay_payment_incident and razorpay_verify are record-only", () => {
  async function seed() {
    const store = makeStore({ orders: [order()] });
    await deliver(liveHandler(store), bodies["refund.processed"]());
    await recordFailedEvent({ source: "razorpay_verify", eventId: "verify:test:pay_9", payload: { order_id: "order_9" }, error: "fixture", supabaseClient: store.client });
    return store;
  }

  it("broad replay never selects them; repeated replay never dead-letters them", async () => {
    const store = await seed();
    for (let i = 0; i < 6; i++) {
      const out = await replayFailedEvents({ supabaseClient: store.client, force: true });
      expect(out.total).toBe(0);
    }
    expect(store.tables.failed_events.map((r) => [r.source, r.status, r.attempts])).toEqual([
      ["razorpay_payment_incident", "pending", 1],
      ["razorpay_verify", "pending", 1],
    ]);
  });

  it.each(["razorpay_payment_incident", "razorpay_verify"])("explicit source=%s: reported as record-only skip, row untouched", async (source) => {
    const store = await seed();
    const before = JSON.stringify(store.tables.failed_events);
    const out = await replayFailedEvents({ supabaseClient: store.client, force: true, source });
    expect(out).toMatchObject({ total: 1, skipped: 1, dead: 0, replayed: 0 });
    expect(out.results[0].error).toBe(`Record-only incident: replay is not applicable to ${source}`);
    expect(JSON.stringify(store.tables.failed_events)).toBe(before);
  });
});

describe("GET /api/admin/replay covers incident rows", () => {
  const get = (q: string) => adminGet(new Request(`https://app.test/api/admin/replay${q}`));

  it("source filter returns sanitized incident rows; razorpay_verify stays visible under its own filter", async () => {
    const store = makeStore({ orders: [order()] });
    const handler = liveHandler(store);
    await deliver(handler, bodies["refund.processed"](), { eventId: "evt_a" });
    await deliver(handler, bodies["payment.failed"](), { eventId: "evt_b" });
    await recordFailedEvent({ source: "razorpay_verify", eventId: "verify:test:pay_9", payload: { order_id: "order_9" }, error: "verify fixture", supabaseClient: store.client });
    adminAuth.client = store.client;

    const res = await get("?source=razorpay_payment_incident");
    expect(res.status).toBe(200);
    const text = await res.clone().text();
    const { items } = await res.json();
    expect(items.map((i: any) => i.event_id).sort()).toEqual(["payment.failed:pay_1", "refund.processed:rfnd_1"]);
    expect(items.every((i: any) => i.source === "razorpay_payment_incident" && !("payload" in i))).toBe(true);
    expect(items.find((i: any) => i.event_id === "refund.processed:rfnd_1").error).toContain("refund=rfnd_1 payment=pay_1 order=order_1 amount=49900 INR");
    noPii(text);

    const verify = await (await get("?source=razorpay_verify")).json();
    expect(verify.items.map((i: any) => i.event_id)).toEqual(["verify:test:pay_9"]);
  });

  it("non-admin callers get 403 and no rows", async () => {
    const store = makeStore({ orders: [order()] });
    await deliver(liveHandler(store), bodies["refund.processed"]());
    adminAuth.client = store.client;
    adminAuth.isAdmin = false;
    const res = await get("?source=razorpay_payment_incident");
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("rfnd_1");
  });
});

// Negative controls: copies of the real source with one safeguard removed must break the assertions above.
describe("negative controls", () => {
  async function mutant(file: string, from: string, to: string) {
    const src = fs.readFileSync(file, "utf8");
    expect(src).toContain(from);
    const copy = path.join(path.dirname(file), `${path.basename(file, ".ts")}.mutant-${Math.random().toString(36).slice(2)}.ts`);
    fs.writeFileSync(copy, src.replace(from, to));
    try { return await import(/* @vite-ignore */ copy); } finally { fs.unlinkSync(copy); }
  }

  it("skipping incident recording: no row is written, so the incident test fails", async () => {
    const mod = await mutant(WEBHOOK_FILE, "const recorded = await recordFailedEvent({", "const recorded = { ok: true } || ({");
    const store = makeStore({ orders: [order()] });
    await expect(assertSanitizedIncident(liveHandler(store, mod.POST ?? mod.default), store, "refund.processed")).rejects.toThrow(/length of 1/);
  });

  it("storing the raw payload: PII reaches failed_events, so the sanitization test fails", async () => {
    const mod = await mutant(WEBHOOK_FILE, "payload: incident,", "payload: { ...incident, raw: payload },");
    const store = makeStore({ orders: [order()] });
    await expect(assertSanitizedIncident(liveHandler(store, mod.POST ?? mod.default), store, "refund.processed")).rejects.toThrow(/not to contain/);
  });

  it("removing the replay record-only guards: the incident row dead-letters", async () => {
    // The list moved to ./deadLetter when the dead-letter insert became a leaf (2 Jan 2027), and a mutant copy of one
    // file cannot rewrite the other: mutating the declaration there would leave this module's import pointing at the
    // real list and the mutation would do nothing. So the mutation is on this module's own binding of it, which is what
    // both guards below read - the broad replay's `neq` filter and the skip that keeps an incident row from
    // dead-lettering. Same fact, same assertion; `mutant` still fails loudly if the text it rewrites is not there.
    // The leaf's list is still imported, under an alias nothing reads, and the local const is the empty list both guards
    // read. The alias is what keeps this legal: a const beside an import of the SAME name in one module is a
    // redeclaration the module cannot even load with, not a shadow, so the mutation has to rename the import (reviewer,
    // 2 Jan 2027, tested in node 22).
    const mod = await mutant(
      FAILED_EVENTS_FILE,
      "import {\n  RECORD_ONLY_SOURCES,\n",
      "const RECORD_ONLY_SOURCES: readonly string[] = [];\nimport {\n  RECORD_ONLY_SOURCES as RECORD_ONLY_SOURCES_LEAF,\n",
    );
    const store = makeStore({ orders: [order()] });
    await mod.recordFailedEvent({ source: "razorpay_payment_incident", eventId: "refund.processed:rfnd_1", payload: {}, error: "x", supabaseClient: store.client });
    for (let i = 0; i < 6; i++) await mod.replayFailedEvents({ supabaseClient: store.client, force: true });
    expect(store.tables.failed_events[0].status).toBe("dead");
  });
});
