/**
 * Netlify mirror of the payment receipt route (netlify/functions/billing-razorpay-receipt.ts).
 * Same cases run against the Next edge route and the Netlify handler: status, error code and receipt
 * body must match. No live Razorpay call, no charge, no refund: fetch and Supabase are injected.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { GET } from "@/app/api/billing/razorpay/receipt/route";
import { createHandler } from "../../../netlify/functions/billing-razorpay-receipt";

const SECRET = "receipt_fixture_secret_DO_NOT_LEAK";
const OWNER = "owner-user";
const ROOT = path.join(__dirname, "..", "..", "..");
const FN_FILE = path.join(ROOT, "netlify", "functions", "billing-razorpay-receipt.ts");

const paidRow = () => ({
  id: "po-1", user_id: OWNER, provider: "razorpay", mode: "test", provider_order_id: "order_test_1",
  plan_code: "monthly", addon_code: null, amount_paise: 49900, currency: "INR", status: "paid",
  paid_at: "2026-11-27T05:01:00Z",
});
const capture = (over: Record<string, any> = {}) => ({
  id: "pay_1", entity: "payment", order_id: "order_test_1", status: "captured", amount: 49900, currency: "INR",
  email: "payer@example.com", contact: "+910000000000", card: { last4: "1111" }, ...over,
});

// Row lookup honours the handler's filters, so dropping the ownership filter changes the outcome.
function admin(row: any, userId = OWNER, authFails = false) {
  return {
    auth: { getUser: async () => (authFails ? { data: { user: null }, error: { message: "bad" } } : { data: { user: { id: userId } }, error: null }) },
    from: () => {
      const f: Record<string, any> = {};
      const b: any = {
        select: () => b,
        eq: (c: string, v: any) => ((f[c] = v), b),
        maybeSingle: async () => ({
          data: row && Object.entries(f).every(([c, v]) => row[c] === v) ? row : null, error: null,
        }),
        insert: () => { throw new Error("receipt must never write"); },
        update: () => { throw new Error("receipt must never write"); },
        upsert: () => { throw new Error("receipt must never write"); },
        delete: () => { throw new Error("receipt must never write"); },
      };
      return b;
    },
  };
}

type Opts = {
  row?: any; userId?: string; fetchFn?: any; env?: Record<string, string>; id?: string | null;
  auth?: string | null; authFails?: boolean; method?: string;
};
type Out = { status: number; headers: Record<string, string>; text: string };

const ENV_KEYS = ["NEXT_PUBLIC_BILLING_ENABLED", "RAZORPAY_KEY_ID", "NEXT_PUBLIC_RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"];
const baseEnv = (o?: Record<string, string>) => ({
  NEXT_PUBLIC_BILLING_ENABLED: "true", RAZORPAY_KEY_ID: "rzp_test_fixture", RAZORPAY_KEY_SECRET: SECRET, ...o,
});
const defaultFetch = () => vi.fn(async () => new Response(JSON.stringify({ items: [capture()] }), { status: 200 }));

async function callNext(o: Opts, handler: typeof GET = GET): Promise<Out> {
  const id = o.id === undefined ? "po-1" : o.id;
  const req: any = new Request(`https://app.test/api/billing/razorpay/receipt${id === null ? "" : `?id=${id}`}`, {
    method: o.method ?? "GET",
    headers: o.auth === null ? {} : { Authorization: o.auth ?? "Bearer t" },
  });
  req.__testDeps = {
    env: baseEnv(o.env),
    getSupabaseAdmin: () => admin(o.row === undefined ? paidRow() : o.row, o.userId, o.authFails),
    fetchFn: o.fetchFn ?? defaultFetch(),
  };
  const res = await handler(req);
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), text: await res.text() };
}

async function callNetlify(o: Opts, make: typeof createHandler = createHandler): Promise<Out> {
  const saved: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, baseEnv(o.env));
  try {
    const id = o.id === undefined ? "po-1" : o.id;
    const handler = make({
      getSupabaseAdmin: () => admin(o.row === undefined ? paidRow() : o.row, o.userId, o.authFails),
      fetchFn: o.fetchFn ?? defaultFetch(),
    });
    const res: any = await handler({
      httpMethod: o.method ?? "GET",
      headers: o.auth === null ? {} : { authorization: o.auth ?? "Bearer t" },
      queryStringParameters: id === null ? {} : { id },
    });
    return { status: res.statusCode, headers: Object.fromEntries(Object.entries(res.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)])), text: res.body ?? "" };
  } finally {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

let logs: string[];
beforeEach(() => {
  logs = [];
  for (const m of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: any[]) => void logs.push(a.map(String).join(" ")));
  }
});
afterEach(() => vi.restoreAllMocks());

const json = (o: Out) => { try { return JSON.parse(o.text); } catch { return {}; } };

// Case table: every case runs through BOTH handlers and must agree on status, code and receipt.
const CASES: [string, () => Opts, number, string | undefined][] = [
  ["paid owner gets a receipt", () => ({}), 200, undefined],
  ["add-on order", () => ({ row: { ...paidRow(), plan_code: null, addon_code: "addon_10" } }), 200, undefined],
  ["missing authorization header", () => ({ auth: null }), 401, "UNAUTHORIZED"],
  ["non-bearer authorization", () => ({ auth: "Basic abc" }), 401, "UNAUTHORIZED"],
  ["invalid session token", () => ({ authFails: true }), 401, "UNAUTHORIZED"],
  ["another user's order", () => ({ userId: "someone-else" }), 404, "ORDER_NOT_FOUND"],
  ["unknown order id", () => ({ id: "nope" }), 404, "ORDER_NOT_FOUND"],
  ["missing order id", () => ({ id: null }), 400, "INVALID_ORDER_ID"],
  ["over-long order id", () => ({ id: "x".repeat(65) }), 400, "INVALID_ORDER_ID"],
  ["created order", () => ({ row: { ...paidRow(), status: "created" } }), 409, "ORDER_NOT_PAID"],
  ["failed order", () => ({ row: { ...paidRow(), status: "failed" } }), 409, "ORDER_NOT_PAID"],
  ["expired order", () => ({ row: { ...paidRow(), status: "expired" } }), 409, "ORDER_NOT_PAID"],
  ["incomplete order record", () => ({ row: { ...paidRow(), plan_code: null, addon_code: null } }), 409, "INVALID_ORDER_STATE"],
  ["wrong provider", () => ({ row: { ...paidRow(), provider: "stripe" } }), 400, "INVALID_PROVIDER"],
  ["live order on test keys", () => ({ row: { ...paidRow(), mode: "live" } }), 400, "MODE_MISMATCH"],
  ["test order on live keys", () => ({ env: { RAZORPAY_KEY_ID: "rzp_live_fixture" } }), 400, "MODE_MISMATCH"],
  ["billing disabled", () => ({ env: { NEXT_PUBLIC_BILLING_ENABLED: "false" } }), 503, "BILLING_DISABLED"],
  ["missing secret", () => ({ env: { RAZORPAY_KEY_SECRET: "" } }), 503, "RAZORPAY_NOT_CONFIGURED"],
  ["unknown key mode", () => ({ env: { RAZORPAY_KEY_ID: "bad_key" } }), 503, "RAZORPAY_NOT_CONFIGURED"],
  ["provider error", () => ({ fetchFn: vi.fn(async () => new Response(JSON.stringify({ error: SECRET }), { status: 500 })) }), 502, "PROVIDER_VERIFICATION_FAILED"],
  ["network error", () => ({ fetchFn: vi.fn(async () => { throw new Error(`boom ${SECRET}`); }) }), 502, "PROVIDER_VERIFICATION_FAILED"],
  ["no captured payment", () => ({ fetchFn: items([capture({ status: "authorized" })]) }), 409, "PAYMENT_NOT_CONFIRMED"],
  ["two captured payments", () => ({ fetchFn: items([capture(), capture({ id: "pay_2" })]) }), 409, "PAYMENT_NOT_CONFIRMED"],
  ["payment for another order", () => ({ fetchFn: items([capture({ order_id: "order_other" })]) }), 409, "PAYMENT_NOT_CONFIRMED"],
  ["empty payment list", () => ({ fetchFn: items([]) }), 409, "PAYMENT_NOT_CONFIRMED"],
  ["amount mismatch", () => ({ fetchFn: items([capture({ amount: 100 })]) }), 409, "PAYMENT_MISMATCH"],
  ["currency mismatch", () => ({ fetchFn: items([capture({ currency: "USD" })]) }), 409, "PAYMENT_MISMATCH"],
  ["missing payment id", () => ({ fetchFn: items([capture({ id: "" })]) }), 409, "PAYMENT_MISMATCH"],
];
function items(list: any[]) {
  return vi.fn(async () => new Response(JSON.stringify({ items: list }), { status: 200 }));
}

describe("receipt: Next route and Netlify mirror agree", () => {
  it.each(CASES)("%s", async (_name, make, status, code) => {
    const next = await callNext(make());
    const net = await callNetlify(make());
    expect(next.status).toBe(status);
    expect(net.status).toBe(status);
    expect(json(net).code).toBe(code);
    expect(json(net).code).toBe(json(next).code);
    expect(json(net).receipt).toEqual(json(next).receipt);
    if (status === 200) expect(json(net).receipt.status).toBe("paid");
    else expect(json(net).receipt).toBeUndefined();
    // no-store on success and on every error, on both
    expect(next.headers["cache-control"]).toBe("no-store");
    expect(net.headers["cache-control"]).toBe("no-store");
  });

  it("receipt body is the exact expected shape and Razorpay is called once, read-only", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ items: [capture({ status: "failed", id: "pay_0" }), capture()] }), { status: 200 }));
    const net = await callNetlify({ fetchFn });
    expect(net.status).toBe(200);
    expect(json(net).receipt).toEqual({
      title: "Payment receipt", order_reference: "order_test_1", provider_payment_id: "pay_1",
      item: { type: "plan", code: "monthly" }, amount_paise: 49900, currency: "INR",
      paid_at: "2026-11-27T05:01:00Z", mode: "test", status: "paid",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as any[];
    expect(url).toBe("https://api.razorpay.com/v1/orders/order_test_1/payments");
    expect(init.method).toBe("GET");
  });

  it("refused cases never call Razorpay (other user, unpaid, wrong mode, wrong provider, bad auth)", async () => {
    for (const o of [{ userId: "someone-else" }, { row: { ...paidRow(), status: "created" } }, { row: { ...paidRow(), mode: "live" } },
      { row: { ...paidRow(), provider: "stripe" } }, { auth: null }, { authFails: true }, { method: "POST" }]) {
      const fetchFn = vi.fn();
      await callNetlify({ ...o, fetchFn });
      expect(fetchFn).not.toHaveBeenCalled();
    }
  });
});

describe("netlify receipt handler specifics", () => {
  it("only GET: POST, PUT and DELETE are 405 with no-store; OPTIONS is a CORS preflight", async () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const r = await callNetlify({ method });
      expect(r.status).toBe(405);
      expect(r.headers["cache-control"]).toBe("no-store");
    }
    const pre: any = await createHandler()({ httpMethod: "OPTIONS", headers: { origin: "https://careermonke.com" } });
    expect([200, 204]).toContain(pre.statusCode);
    expect(pre.headers["Access-Control-Allow-Methods"]).toContain("GET");
  });

  it("CORS: allowed origin is echoed, unknown origin is not, and Vary: Origin is always present", async () => {
    const h = createHandler({ getSupabaseAdmin: () => admin(paidRow()), fetchFn: defaultFetch() });
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true"; process.env.RAZORPAY_KEY_ID = "rzp_test_fixture"; process.env.RAZORPAY_KEY_SECRET = SECRET;
    try {
      const ok: any = await h({ httpMethod: "GET", headers: { authorization: "Bearer t", origin: "https://careermonke.com" }, queryStringParameters: { id: "po-1" } });
      expect(ok.headers["Access-Control-Allow-Origin"]).toBe("https://careermonke.com");
      const bad: any = await h({ httpMethod: "GET", headers: { authorization: "Bearer t", origin: "https://evil.example" }, queryStringParameters: { id: "po-1" } });
      expect(bad.headers["Access-Control-Allow-Origin"]).toBeUndefined();
      expect(bad.headers.Vary).toBe("Origin");
    } finally {
      delete process.env.NEXT_PUBLIC_BILLING_ENABLED; delete process.env.RAZORPAY_KEY_ID; delete process.env.RAZORPAY_KEY_SECRET;
    }
  });

  it("Authorization header is read in either case; the id comes only from the query string", async () => {
    const h = createHandler({ getSupabaseAdmin: () => admin(paidRow()), fetchFn: defaultFetch() });
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true"; process.env.RAZORPAY_KEY_ID = "rzp_test_fixture"; process.env.RAZORPAY_KEY_SECRET = SECRET;
    try {
      const up: any = await h({ httpMethod: "GET", headers: { Authorization: "Bearer t" }, queryStringParameters: { id: "po-1" } });
      expect(up.statusCode).toBe(200);
      const fromBody: any = await h({ httpMethod: "GET", headers: { authorization: "Bearer t" }, queryStringParameters: {}, body: JSON.stringify({ id: "po-1" }) });
      expect(fromBody.statusCode).toBe(400);
    } finally {
      delete process.env.NEXT_PUBLIC_BILLING_ENABLED; delete process.env.RAZORPAY_KEY_ID; delete process.env.RAZORPAY_KEY_SECRET;
    }
  });

  it("missing Supabase service config is a safe 503, not a stack trace", async () => {
    const saved = { ...process.env };
    delete process.env.SUPABASE_SERVICE_ROLE_KEY; delete process.env.SUPABASE_SERVICE_KEY;
    Object.assign(process.env, baseEnv());
    try {
      const res: any = await createHandler()({ httpMethod: "GET", headers: { authorization: "Bearer t" }, queryStringParameters: { id: "po-1" } });
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body).code).toBe("BILLING_CONFIG_MISSING");
    } finally {
      process.env = saved;
    }
  });

  it("never writes: every Supabase write method on the admin client throws, and no case triggers one", async () => {
    for (const [, make] of CASES) {
      const r = await callNetlify(make());
      expect(r.status).not.toBe(500);
    }
  });

  it("never exposes the secret, the raw provider payload or payer details in responses or logs", async () => {
    const bodies: string[] = [];
    for (const fetchFn of [
      undefined,
      vi.fn(async () => new Response(JSON.stringify({ error: SECRET }), { status: 401 })),
      vi.fn(async () => { throw new Error(SECRET); }),
      vi.fn(async () => new Response(JSON.stringify({ items: [capture({ amount: 1 })] }), { status: 200 })),
    ]) {
      bodies.push((await callNetlify({ fetchFn })).text);
    }
    expect(logs.some((l) => l.includes("billing-razorpay-receipt"))).toBe(true);
    const all = bodies.join("\n") + logs.join("\n");
    for (const leak of [SECRET, btoa(`rzp_test_fixture:${SECRET}`), "payer@example.com", "+910000000000", "last4"]) {
      expect(all).not.toContain(leak);
    }
  });
});

describe("netlify routing and posture", () => {
  const toml = fs.readFileSync(path.join(ROOT, "netlify.toml"), "utf8");
  it("netlify.toml forces /api/billing/razorpay/receipt to the receipt function, like the other billing endpoints", () => {
    const blocks = toml.split("[[redirects]]").slice(1);
    const b = blocks.find((x) => x.includes('from = "/api/billing/razorpay/receipt"'));
    expect(b, "receipt redirect missing").toBeTruthy();
    expect(b).toContain('to = "/.netlify/functions/billing-razorpay-receipt"');
    expect(b).toContain("status = 200");
    expect(b).toContain("force = true");
    // The webhook is not in this list any more: its Netlify function is deleted, because that host serves the static
    // export and 404s on every function path. Its redirect went with the function.
    for (const name of ["order", "subscription", "verify"]) {
      expect(toml).toContain(`from = "/api/billing/razorpay/${name}"`);
    }
  });

  it("every Next billing route that has a Netlify function also has a forced redirect", () => {
    // This case used to assert that EVERY Next billing route has a Netlify function. The webhook disproves that premise:
    // its function is deleted, because the Netlify host serves the static export and 404s on every function path, so
    // the function could never be reached from it. The invariant that is still true, and still worth pinning, is the
    // pairing - a function and its forced redirect exist together or not at all, so one cannot be removed while the
    // other is left pointing at nothing. The webhook is listed by name so that a reinstated redirect without a
    // function behind it reddens here rather than shipping.
    const dir = path.join(ROOT, "src", "app", "api", "billing", "razorpay");
    const hasNoFunction = new Set(["webhook"]);
    for (const name of fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, "route.ts")))) {
      const fn = path.join(ROOT, "netlify", "functions", `billing-razorpay-${name}.ts`);
      if (hasNoFunction.has(name)) {
        expect(fs.existsSync(fn), `the webhook function is deleted on purpose; do not reinstate it`).toBe(false);
        expect(toml, `the webhook must not be redirected to a function that does not exist`).not.toContain(
          `to = "/.netlify/functions/billing-razorpay-${name}"`
        );
        continue;
      }
      expect(fs.existsSync(fn), `function for ${name}`).toBe(true);
      expect(toml, `redirect for ${name}`).toContain(`to = "/.netlify/functions/billing-razorpay-${name}"`);
    }
  });
});

// Negative controls: the same assertions against a copy of the function with one check removed must fail.
describe("netlify receipt negative controls", () => {
  async function mutant(from: string, to: string) {
    const src = fs.readFileSync(FN_FILE, "utf8");
    expect(src).toContain(from);
    const file = path.join(path.dirname(FN_FILE), `billing-razorpay-receipt.mutant-${Math.random().toString(36).slice(2)}.ts`);
    fs.writeFileSync(file, src.replace(from, to));
    try {
      return (await import(/* @vite-ignore */ file)).createHandler as typeof createHandler;
    } finally {
      fs.unlinkSync(file);
    }
  }

  it("without the ownership filter another user's order would get a receipt", async () => {
    const make = await mutant('.eq("user_id", user.id)', "");
    expect((await callNetlify({ userId: "someone-else" }, make)).status).toBe(200);
  });

  it("without the mode check a live order would get a receipt on test keys", async () => {
    const make = await mutant('if (orderMode !== serverMode) return fail(400, "MODE_MISMATCH", "Order mode does not match this environment");', "");
    expect((await callNetlify({ row: { ...paidRow(), mode: "live" } }, make)).status).toBe(200);
  });

  it("without the single-capture rule two captures would get a receipt", async () => {
    const make = await mutant("if (captured.length !== 1) {", "if (captured.length < 1) {");
    expect((await callNetlify({ fetchFn: items([capture(), capture({ id: "pay_2" })]) }, make)).status).toBe(200);
  });

  it("without the amount check a mismatched capture would get a receipt", async () => {
    const make = await mutant("amount !== Number(orderRow.amount_paise) ||", "");
    expect((await callNetlify({ fetchFn: items([capture({ amount: 100 })]) }, make)).status).toBe(200);
  });

  it("without the no-store header the cache assertion fails", async () => {
    const make = await mutant('"Cache-Control": "no-store",', "");
    expect((await callNetlify({}, make)).headers["cache-control"]).toBeUndefined();
  });
});
