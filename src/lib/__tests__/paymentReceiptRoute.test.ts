import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { GET } from "@/app/api/billing/razorpay/receipt/route";

const SECRET = "receipt_fixture_secret_DO_NOT_LEAK";
const OWNER = "owner-user";
const ROUTE_FILE = path.join(__dirname, "..", "..", "app", "api", "billing", "razorpay", "receipt", "route.ts");

const paidRow = () => ({
  id: "po-1", user_id: OWNER, provider: "razorpay", mode: "test", provider_order_id: "order_test_1",
  plan_code: "monthly", addon_code: null, amount_paise: 49900, currency: "INR", status: "paid",
  paid_at: "2026-11-27T05:01:00Z",
});
const capture = (over: Record<string, any> = {}) => ({
  id: "pay_1", entity: "payment", order_id: "order_test_1", status: "captured", amount: 49900, currency: "INR",
  email: "payer@example.com", contact: "+910000000000", card: { last4: "1111" }, ...over,
});

// Row lookup honours the route's filters, so dropping the ownership filter changes the outcome.
function admin(row: any, userId = OWNER) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) },
    from: () => {
      const f: Record<string, any> = {};
      const b: any = {
        select: () => b,
        eq: (c: string, v: any) => ((f[c] = v), b),
        maybeSingle: async () => ({
          data: row && Object.entries(f).every(([c, v]) => row[c] === v) ? row : null, error: null,
        }),
      };
      return b;
    },
  };
}

function call(handler: typeof GET, opts: { row?: any; userId?: string; fetchFn?: any; env?: Record<string, string>; id?: string }) {
  const req: any = new Request(`https://app.test/api/billing/razorpay/receipt?id=${opts.id ?? "po-1"}`, {
    headers: { Authorization: "Bearer t" },
  });
  req.__testDeps = {
    env: { NEXT_PUBLIC_BILLING_ENABLED: "true", RAZORPAY_KEY_ID: "rzp_test_fixture", RAZORPAY_KEY_SECRET: SECRET, ...opts.env },
    getSupabaseAdmin: () => admin(opts.row === undefined ? paidRow() : opts.row, opts.userId),
    fetchFn: opts.fetchFn ?? vi.fn(async () => new Response(JSON.stringify({ items: [capture()] }), { status: 200 })),
  };
  return handler(req);
}

let logs: string[];
beforeEach(() => {
  logs = [];
  for (const m of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: any[]) => void logs.push(a.map(String).join(" ")));
  }
});
afterEach(() => vi.restoreAllMocks());

describe("payment receipt route", () => {
  it("paid owner gets a receipt confirmed with Razorpay, read-only", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ items: [capture({ status: "failed", id: "pay_0" }), capture()] }), { status: 200 }));
    const res = await call(GET, { fetchFn });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).receipt).toEqual({
      title: "Payment receipt", order_reference: "order_test_1", provider_payment_id: "pay_1",
      item: { type: "plan", code: "monthly" }, amount_paise: 49900, currency: "INR",
      paid_at: "2026-11-27T05:01:00Z", mode: "test", status: "paid",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as any[];
    expect(url).toBe("https://api.razorpay.com/v1/orders/order_test_1/payments");
    expect(init.method).toBe("GET");
  });

  it("add-on order is labelled as an add-on", async () => {
    const res = await call(GET, { row: { ...paidRow(), plan_code: null, addon_code: "addon_10" } });
    expect((await res.json()).receipt.item).toEqual({ type: "addon", code: "addon_10" });
  });

  it("another user's order is 404 and Razorpay is never called", async () => {
    const fetchFn = vi.fn();
    const res = await call(GET, { userId: "someone-else", fetchFn });
    expect(res.status).toBe(404);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each(["created", "failed", "expired"])("%s order gets no receipt", async (status) => {
    const fetchFn = vi.fn();
    const res = await call(GET, { row: { ...paidRow(), status }, fetchFn });
    expect(res.status).toBe(409);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("wrong provider is rejected", async () => {
    expect((await call(GET, { row: { ...paidRow(), provider: "stripe" } })).status).toBe(400);
  });

  it("live order with test keys (and the reverse) is rejected", async () => {
    expect((await call(GET, { row: { ...paidRow(), mode: "live" } })).status).toBe(400);
    expect((await call(GET, { env: { RAZORPAY_KEY_ID: "rzp_live_fixture" } })).status).toBe(400);
  });

  it.each([
    ["billing disabled", { NEXT_PUBLIC_BILLING_ENABLED: "false" }],
    ["missing secret", { RAZORPAY_KEY_SECRET: "" }],
    ["unknown key mode", { RAZORPAY_KEY_ID: "bad_key" }],
  ])("%s is 503", async (_n, env) => {
    expect((await call(GET, { env })).status).toBe(503);
  });

  it.each([
    ["provider error", vi.fn(async () => new Response(JSON.stringify({ error: { description: SECRET } }), { status: 500 }))],
    ["network error", vi.fn(async () => { throw new Error(`boom ${SECRET}`); })],
  ])("%s returns no receipt", async (_n, fetchFn) => {
    const res = await call(GET, { fetchFn });
    expect(res.status).toBe(502);
    expect((await res.json()).receipt).toBeUndefined();
  });

  it.each([
    ["no captured payment", [capture({ status: "authorized" })]],
    ["two captured payments", [capture(), capture({ id: "pay_2" })]],
    ["payment for another order", [capture({ order_id: "order_other" })]],
    ["amount mismatch", [capture({ amount: 100 })]],
    ["currency mismatch", [capture({ currency: "USD" })]],
    ["missing payment id", [capture({ id: "" })]],
    ["empty list", []],
  ])("%s returns no receipt", async (_n, items) => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ items }), { status: 200 }));
    const res = await call(GET, { fetchFn });
    expect(res.status).toBe(409);
    expect((await res.json()).receipt).toBeUndefined();
  });

  it("never exposes the secret or the raw provider payload in responses or logs", async () => {
    const bodies: string[] = [];
    for (const fetchFn of [
      undefined,
      vi.fn(async () => new Response(JSON.stringify({ error: SECRET }), { status: 401 })),
      vi.fn(async () => { throw new Error(SECRET); }),
      vi.fn(async () => new Response(JSON.stringify({ items: [capture({ amount: 1 })] }), { status: 200 })),
    ]) {
      bodies.push(await (await call(GET, { fetchFn })).text());
    }
    expect(logs.some((l) => l.includes("receipt"))).toBe(true); // failure paths did log, so the check is not vacuous
    const all = bodies.join("\n") + logs.join("\n");
    for (const leak of [SECRET, btoa(`rzp_test_fixture:${SECRET}`), "payer@example.com", "+910000000000", "last4"]) {
      expect(all).not.toContain(leak);
    }
  });
});

// Negative control: the same assertions against a copy of the route with one check removed must fail,
// proving the tests above actually depend on the ownership filter and the mode check.
describe("receipt route negative control", () => {
  async function mutant(from: string, to: string) {
    const src = fs.readFileSync(ROUTE_FILE, "utf8");
    expect(src).toContain(from);
    const file = path.join(__dirname, `receiptRoute.mutant-${Math.random().toString(36).slice(2)}.ts`);
    fs.writeFileSync(file, src.replace(from, to));
    try {
      return (await import(/* @vite-ignore */ file)).GET as typeof GET;
    } finally {
      fs.unlinkSync(file);
    }
  }

  it("without the ownership filter another user's order would get a receipt", async () => {
    const handler = await mutant('.eq("user_id", user.id)', "");
    expect((await call(handler, { userId: "someone-else" })).status).toBe(200);
  });

  it("without the mode check a live order would get a receipt on test keys", async () => {
    const handler = await mutant(
      'if (orderMode !== serverMode) return fail(400, "MODE_MISMATCH", "Order mode does not match this environment");',
      ""
    );
    expect((await call(handler, { row: { ...paidRow(), mode: "live" } })).status).toBe(200);
  });
});
