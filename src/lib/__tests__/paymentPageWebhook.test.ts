// The real webhook route into real SQL (PGlite): fulfil_payment_order (20261115a) and 20261230g. Stand-ins onto that SQL:
// the supabase client and the failed_events writer.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

vi.setConfig({ testTimeout: 30000, hookTimeout: 60000 });
const h = vi.hoisted(() => ({ capture: vi.fn(), record: vi.fn() }));
vi.mock("@/lib/analytics/posthogServer", () => ({ capturePaymentEvent: h.capture, paymentPersonProperties: () => ({}) }));
vi.mock("@/lib/jobs/feedPrepoolCache", () => ({ invalidateFeedPrepool: async () => true }));
vi.mock("@/lib/events/failedEvents", async (real) => ({ ...(await real<any>()), recordFailedEvent: h.record }));

import { POST } from "@/app/api/billing/razorpay/webhook/route";
import { RECORD_ONLY_SOURCES } from "@/lib/events/failedEvents";

const DIR = `${__dirname}/../../../supabase/migrations/`;
const PAGE = `${DIR}20261230g_payment_page_grant.sql`;
const [ASHA, RAVI, UNCONFIRMED, DELETED] = [1, 2, 3, 4].map((n) => `${n}1111111-1111-4111-8111-111111111111`);
const db = new PGlite();
let rpcError: Record<string, any> = {};
const rows = async (q: string, v: any[] = []) => (await db.query<any>(q, v)).rows;
const answer = (run: Promise<any>) => run.then((data) => ({ data, error: null }), (e) => ({ data: null, error: { message: e.message, code: e.code } }));

const admin = {
  from(table: string) {
    const v: any[] = [];
    let text = `select * from public.${table} where true`;
    const q: any = {
      select: () => q,
      eq: (c: string, x: any) => (v.push(x), (text += ` and ${c} = $${v.length}`), q),
      delete: () => ((text = `delete from public.${table} where true`), q),
      insert: (r: any) => (v.push(r.event_id), (text = "insert into public.webhook_events values ($1) on conflict do nothing returning *"), q),
      maybeSingle: () => answer(rows(text, v)).then((r) => ({ ...r, data: r.data?.[0] ?? null })),
      then: (ok: any, no: any) => answer(rows(text, v)).then(ok, no),
    };
    return q;
  },
  async rpc(fn: string, args: Record<string, any>) {
    if (rpcError[fn]) return { data: null, error: rpcError[fn] };
    const named = Object.keys(args).map((k, i) => `${k} => $${i + 1}`).join(", ");
    return answer(rows(`select * from public.${fn}(${named})`, Object.values(args)).then((r) => (fn === "payment_page_accounts" ? r : r[0][fn])));
  },
};

/** One page payment as we expect it. `p` overrides the payment entity. */
const pay = (account: any = "asha@example.com", p: any = {}, event = "payment.captured") => {
  const payment = { id: "pay_1", amount: 49900, currency: "INR", order_id: null, invoice_id: null, method: "upi", email: "void@razorpay.com",
    notes: { careermonke_account_email: account, phone: "+919800000001" }, ...p };
  return { event, payload: { payment: { entity: payment }, ...(event === "order.paid" ? { order: { entity: { id: p.order_id, notes: [] } } } : {}) } };
};
let seq = 0;
async function deliver(body: any, eventId = `evt_${++seq}`) {
  const raw = JSON.stringify(body);
  const signature = crypto.createHmac("sha256", "whsec_test").update(raw).digest("hex");
  const req = new Request("http://localhost/", { method: "POST", headers: { "x-razorpay-signature": signature, "x-razorpay-event-id": eventId }, body: raw });
  (req as any).__testDeps = { getSupabaseAdmin: () => admin };
  const res = await POST(req);
  return { status: res.status, ...(await res.json()) };
}
const orders = () => rows("select * from public.payment_orders");
const queue = () => rows("select * from public.failed_events where status = 'pending'");
/** [plan, days left] */
const access = async (user = ASHA) => {
  const [s] = await rows("select * from public.subscriptions where user_id = $1", [user]);
  return s && [s.plan_id, Math.round((new Date(s.current_period_end).getTime() - Date.now()) / 86_400_000)];
};
async function heldAs(reason: string, body: any) {
  expect(await deliver(body)).toMatchObject({ status: 200, held: true, reason });
  expect(await orders()).toEqual([]);
  expect((await queue()).map((r) => [r.event_id, r.payload.reason])).toEqual([["pay_1", reason]]);
  expect(h.capture).not.toHaveBeenCalled();
}

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid, email text, email_confirmed_at timestamptz, deleted_at timestamptz);
    CREATE TABLE public.plans (code text, is_active boolean, price_paise int, duration_days int);
    CREATE TABLE public.addon_packs (code text, sets int, validity_days int);
    CREATE TABLE public.subscriptions (id uuid DEFAULT gen_random_uuid(), user_id uuid UNIQUE, subscription_id text, plan_id text,
      provider text, status text, current_period_start timestamptz, current_period_end timestamptz, cancel_at_period_end boolean,
      metadata jsonb, currency text, amount numeric, updated_at timestamptz);
    CREATE TABLE public.payment_orders (id uuid DEFAULT gen_random_uuid(), user_id uuid, provider text DEFAULT 'razorpay',
      provider_order_id text UNIQUE, plan_code text, addon_code text, amount_paise int, currency text DEFAULT 'INR',
      status text DEFAULT 'created', created_at timestamptz DEFAULT clock_timestamp(), paid_at timestamptz, mode text, metadata jsonb DEFAULT '{}',
      provider_payment_id text, provider_payment_method text, provider_amount_paise int);
    CREATE UNIQUE INDEX payment_orders_provider_payment_id_key ON public.payment_orders (provider_payment_id);
    CREATE TABLE public.blocked_users (user_id uuid);
    CREATE TABLE public.user_addon_credits (id uuid, user_id uuid, sets_remaining int, expires_at timestamptz, order_id uuid);
    CREATE TABLE public.webhook_events (event_id text PRIMARY KEY);
    CREATE TABLE public.failed_events (source text, event_id text PRIMARY KEY, payload jsonb, error text, status text, last_attempt_at timestamptz);
    INSERT INTO public.plans VALUES ('weekly', true, 49900, 7), ('monthly', true, 79900, 30), ('quarterly', true, 179900, 90);
    INSERT INTO auth.users VALUES ('${ASHA}', 'asha@example.com', now(), NULL), ('${RAVI}', 'ravi@example.com', now(), NULL),
      ('${UNCONFIRMED}', 'squatted@example.com', NULL, NULL), ('${DELETED}', 'gone@example.com', now(), now());`);
  await db.exec(/CREATE OR REPLACE FUNCTION public\.fulfil_payment_order\([\s\S]*?\n\$\$;/.exec(readFileSync(`${DIR}20261115a_autorenew.sql`, "utf8"))![0]);
  if (existsSync(PAGE)) await db.exec(readFileSync(PAGE, "utf8"));
});
afterAll(() => db.close());

beforeEach(async () => {
  await db.exec("TRUNCATE public.payment_orders, public.subscriptions, public.failed_events, public.webhook_events, public.blocked_users");
  rpcError = {};
  h.capture.mockReset().mockResolvedValue({ ok: true });
  h.record.mockReset().mockImplementation(async (r: any) => {
    await rows("insert into public.failed_events values ($1, $2, $3, $4, 'pending') on conflict do nothing", [r.source, r.eventId, r.payload, r.error]);
    return { ok: true };
  });
  const env = { NEXT_PUBLIC_BILLING_ENABLED: "true", RAZORPAY_WEBHOOK_SECRET: "whsec_test", NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_live_x", RAZORPAY_PAGE_ACCOUNT_FIELD: "CareerMonke account email" };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
});

it.each([[49900, "weekly", 7], [79900, "monthly", 30], [179900, "quarterly", 90]])("%i paise grants %s for %i days, whatever else was typed", async (amount, plan, days) => {
  expect(await deliver(pay(0, { amount, notes: { "CareerMonke Account Email": " Asha@Example.com ", plan: "other" } }))).toMatchObject({ status: 200, fulfilled: true, isPro: true });
  expect(await access()).toEqual([plan, days]);
  expect(await orders()).toMatchObject([{ user_id: ASHA, plan_code: plan, amount_paise: amount, status: "paid", provider_payment_id: "pay_1" }]);
});

it("a test-mode payment grants no access", async () => {
  vi.stubEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", "rzp_test_x");
  expect(await deliver(pay())).toMatchObject({ status: 200, testMode: true, isPro: false });
  expect(await access()).toBeUndefined();
});

const ORDER = { order_id: "order_P" };
it.each([
  ["the same delivery", pay(), pay(), "evt_a"],
  ["a new event id", pay(), pay(), "evt_b"],
  ["captured, then order.paid", pay(undefined, ORDER), pay(undefined, ORDER, "order.paid"), "evt_b"],
  ["order.paid, then captured with no order id", pay(undefined, ORDER, "order.paid"), pay(), "evt_b"],
])("one payment grants once: %s", async (_name, first, second, event) => {
  expect((await deliver(first, "evt_a")).fulfilled).toBe(true);
  expect((await deliver(second, event)).status).toBe(200);
  expect([(await orders()).length, await access(), await queue()]).toEqual([1, ["weekly", 7], []]);
  expect(h.capture).toHaveBeenCalledTimes(1);
});

it("a database failure is retried, and the retry grants once and clears the record", async () => {
  rpcError = { fulfil_payment_page_payment: { code: "57014" } };
  expect((await deliver(pay(), "evt_a")).status).toBe(500);
  expect(await queue()).toHaveLength(1);
  rpcError = {};
  expect((await deliver(pay(), "evt_a")).fulfilled).toBe(true);
  expect(await queue()).toEqual([]);
});

it.each([
  ["no account has the address", pay("nobody@example.com"), "NO_MATCH"],
  ["the address was never confirmed", pay("squatted@example.com"), "NO_MATCH"],
  ["the account was deleted", pay("gone@example.com"), "NO_MATCH"],
  ["only the checkout address matches", pay("typo@example.com", { email: "asha@example.com" }), "NO_MATCH"],
  ["the checkout address is a second account's", pay("asha@example.com", { email: "ravi@example.com" }), "TWO_ACCOUNTS_MATCH"],
  ["the field is missing", pay(0, { notes: [], email: "asha@example.com" }), "NO_ACCOUNT_EMAIL"],
  ["the field holds Razorpay's placeholder", pay("void@razorpay.com"), "NO_ACCOUNT_EMAIL"],
  ["the amount is no plan's price", pay(undefined, { amount: 50000 }), "AMOUNT_MATCHES_NO_PLAN"],
  ["the currency is not INR", pay(undefined, { currency: "USD" }), "AMOUNT_MATCHES_NO_PLAN"],
])("held, nothing granted: %s", async (_name, body, reason) => {
  await heldAs(reason, body);
  expect(await rows("select * from public.subscriptions")).toEqual([]);
  expect(JSON.stringify(await queue())).not.toMatch(/@example|9800000001/);
});

it("a held payment is never replayed, and one that cannot be recorded is retried", async () => {
  expect(RECORD_ONLY_SOURCES).toContain("razorpay_payment_page");
  h.record.mockResolvedValue({ ok: false });
  expect((await deliver(pay("nobody@example.com"))).status).toBe(500);
});

it("without the migration the payment is held, not refused for a day", async () => {
  rpcError = { payment_page_accounts: { code: "PGRST202" } };
  await heldAs("SETUP_INCOMPLETE", pay());
});

it("a person grants a held payment once, and it leaves the queue", async () => {
  await deliver(pay("nobody@example.com"));
  const grant = async (user: string) => (await rows("select public.fulfil_payment_page_payment('pay_1', null, $1, 49900, 'INR', null, 'live') r", [user]))[0].r;
  expect(await grant(RAVI)).toMatchObject({ success: true, already_paid: false });
  expect(await grant(ASHA)).toMatchObject({ success: true, already_paid: true, user_id: RAVI });
  expect(await deliver(pay())).toMatchObject({ alreadyPaid: true });
  expect([await queue(), await access(ASHA), await access(RAVI)]).toEqual([[], undefined, ["weekly", 7]]);
});

it.each([
  ["an active mandate", "'sub_1', 'weekly', 'active', now() + interval '3 days'", "ACTIVE_MANDATE"],
  ["a mandate whose renewal is being retried", "'sub_1', 'weekly', 'in_grace_period', now() - interval '1 day'", "ACTIVE_MANDATE"],
  ["a longer plan", "NULL, 'quarterly', 'active', now() + interval '60 days'", "LONGER_PLAN_ACTIVE"],
  ["a plan we cannot compare", "NULL, 'legacy', 'active', now() + interval '60 days'", "LONGER_PLAN_ACTIVE"],
  ["no end date", "NULL, 'monthly', 'active', NULL", "PLAN_HAS_NO_END_DATE"],
  ["a block", "NULL, 'weekly', 'expired', now()", "USER_BANNED"],
])("held, account untouched: %s", async (_name, values, reason) => {
  await db.exec(`INSERT INTO public.subscriptions (user_id, subscription_id, plan_id, status, current_period_end) VALUES ('${ASHA}', ${values})`);
  if (reason === "USER_BANNED") await db.exec(`INSERT INTO public.blocked_users VALUES ('${ASHA}')`);
  const before = await rows("select * from public.subscriptions");
  await heldAs(reason, pay());
  expect(await rows("select * from public.subscriptions")).toEqual(before);
});

it.each([["with our notes", { user_id: RAVI }], ["with no notes", []]])("our own order, %s, still takes the order path", async (_name, notes) => {
  await db.exec(`INSERT INTO public.payment_orders (user_id, provider_order_id, plan_code, amount_paise, mode) VALUES ('${RAVI}', 'order_O', 'monthly', 79900, 'live')`);
  expect(await deliver(pay(0, { order_id: "order_O", amount: 79900, notes }))).toMatchObject({ status: 200, fulfilled: true });
  expect(await access(RAVI)).toEqual(["monthly", 30]);
});

it("everything else is answered as on main", async () => {
  const lost = pay(0, { order_id: "order_X", notes: { user_id: ASHA, careermonke_account_email: "asha@example.com" } });
  expect((await deliver(lost)).code).toBe("ORDER_NOT_FOUND");
  expect((await deliver(pay(undefined, { order_id: "order_Y", invoice_id: "inv_1" }))).code).toBe("ORDER_NOT_FOUND");
  vi.stubEnv("RAZORPAY_PAGE_ACCOUNT_FIELD", "");
  expect((await deliver(pay())).code).toBe("MISSING_ORDER_ID");
  expect([await orders(), await queue()]).toEqual([[], []]);
});

it("readers cannot call either function", async () => {
  const found = await rows(`select proname, has_function_privilege('anon', oid, 'EXECUTE') or has_function_privilege('authenticated', oid, 'EXECUTE') open
    from pg_proc where proname in ('payment_page_accounts', 'fulfil_payment_page_payment') order by 1`);
  expect(found).toEqual([{ proname: "fulfil_payment_page_payment", open: false }, { proname: "payment_page_accounts", open: false }]);
});
