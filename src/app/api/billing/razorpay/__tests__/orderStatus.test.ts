// The pending panel's own view of the order: one of the caller's own orders, by the provider order id the
// checkout already holds. Read-only. It answers "did this order become paid", never "is this user Pro".
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { GET } from "@/app/api/billing/razorpay/order-status/route";
import { createHandler as createNetlifyHandler } from "../../../../../../netlify/functions/billing-razorpay-order-status";

const CF_ENV = {
  NEXT_PUBLIC_BILLING_ENABLED: "true",
  NEXT_PUBLIC_SUPABASE_URL: "https://fixture.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key",
};

// The mock enforces ownership the way the database does: a row is only visible when the query actually
// filtered on user_id and that filter matches the row's owner. A no-op eq chain would keep every test green
// with the user_id filter deleted from the route, which is exactly the mistake this file exists to catch.
function admin(opts: { user?: any; order?: any; sub?: any; subError?: any } = {}) {
  const eqs: Record<string, Array<{ column: string; value: any }>> = {};
  const from = (table: string) => {
    eqs[table] = eqs[table] || [];
    const chain: any = {
      select: () => chain,
      eq: (column: string, value: any) => {
        eqs[table].push({ column, value });
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        const sessionUser = "user" in opts ? opts.user : { id: "u-1" };
        const scopedTo = eqs[table].filter((e) => e.column === "user_id").map((e) => e.value);
        // No user_id filter, or a filter for someone else: the row is not this caller's to read.
        if (scopedTo.length === 0) return { data: null, error: { message: "query is not scoped to a user" } };
        if (scopedTo.some((v) => v !== sessionUser?.id)) return { data: null, error: null };
        if (table === "payment_orders") {
          const row = opts.order ?? null;
          if (row && row.user_id && row.user_id !== sessionUser?.id) return { data: null, error: null };
          return { data: row, error: null };
        }
        if (table === "subscriptions") {
          const row = opts.sub ?? null;
          if (row && row.user_id && row.user_id !== sessionUser?.id) return { data: null, error: null };
          return { data: row, error: opts.subError ?? null };
        }
        return { data: null, error: null };
      },
    };
    return chain;
  };
  return {
    eqs,
    auth: { getUser: async () => ({ data: { user: "user" in opts ? opts.user : { id: "u-1" } }, error: null }) },
    from,
  };
}

function req(opts: { id?: string; auth?: string; cfEnv?: any; admin?: any } = {}) {
  const headers: Record<string, string> = {};
  if (opts.auth !== undefined) headers.authorization = opts.auth;
  const url = `http://localhost/api/billing/razorpay/order-status${opts.id === undefined ? "" : `?id=${encodeURIComponent(opts.id)}`}`;
  const r = new Request(url, { method: "GET", headers });
  (r as any).__testDeps = { cfEnv: opts.cfEnv ?? CF_ENV, getSupabaseAdmin: () => opts.admin ?? admin() };
  return r;
}

beforeEach(() => vi.clearAllMocks());

describe("GET /api/billing/razorpay/order-status", () => {
  it("refuses without a session", async () => {
    const res = await GET(req({ id: "order_a" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("refuses an invalid session", async () => {
    const res = await GET(req({ id: "order_a", auth: "Bearer stale", admin: admin({ user: null }) }));
    expect(res.status).toBe(401);
  });

  it("requires an order id", async () => {
    const res = await GET(req({ auth: "Bearer tok" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_ORDER_ID");
  });

  it("is scoped to the caller: someone else's paid order is not found", async () => {
    const res = await GET(
      req({
        id: "order_other",
        auth: "Bearer tok",
        admin: admin({ order: { user_id: "u-2", status: "paid", plan_code: "monthly" } }),
      })
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("ORDER_NOT_FOUND");
  });

  it("reads the order by the session user's id, not by the provider order id alone", async () => {
    const a = admin({ order: { status: "created", plan_code: "monthly" } });
    await GET(req({ id: "order_f", auth: "Bearer tok", admin: a }));
    expect(a.eqs.payment_orders).toContainEqual({ column: "provider_order_id", value: "order_f" });
    expect(a.eqs.payment_orders).toContainEqual({ column: "user_id", value: "u-1" });
  });

  it("a different session user does not get another user's row even with the right order id", async () => {
    const res = await GET(
      req({
        id: "order_g",
        auth: "Bearer tok",
        admin: admin({ user: { id: "u-2" }, order: { user_id: "u-1", status: "paid", plan_code: "monthly" } }),
      })
    );
    expect(res.status).toBe(404);
  });

  it("reports an unpaid order as not paid, without a plan", async () => {
    const res = await GET(req({ id: "order_p", auth: "Bearer tok", admin: admin({ order: { status: "created", plan_code: "monthly" } }) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "created", paid: false });
  });

  it("reports a paid order with the plan name and the stored end date", async () => {
    const res = await GET(
      req({
        id: "order_q",
        auth: "Bearer tok",
        admin: admin({
          order: { status: "paid", plan_code: "monthly", addon_code: null, paid_at: "2026-12-10T05:00:00Z" },
          sub: { plan_id: "monthly", current_period_end: "2027-01-09T05:00:00Z", status: "active" },
        }),
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "paid",
      paid: true,
      planName: "Monthly",
      planCode: "monthly",
      paidAt: "2026-12-10T05:00:00Z",
      periodEnd: "2027-01-09T05:00:00Z",
    });
  });

  it("still reports paid when the subscription read fails: the order is the fact", async () => {
    const res = await GET(
      req({
        id: "order_r",
        auth: "Bearer tok",
        admin: admin({
          order: { status: "paid", plan_code: "weekly", addon_code: null, paid_at: null },
          subError: { message: "fixture read failure" },
        }),
      })
    );
    const body = await res.json();
    expect(body.paid).toBe(true);
    expect(body.planName).toBe("Weekly");
    expect(body.periodEnd).toBeNull();
  });

  it("billing disabled: 503, no order read", async () => {
    const res = await GET(req({ id: "order_a", auth: "Bearer tok", cfEnv: { ...CF_ENV, NEXT_PUBLIC_BILLING_ENABLED: "false" } }));
    expect(res.status).toBe(503);
  });
});

// The Netlify mirror must answer exactly like the Next route: same auth, same ownership, same body. This host
// serves no functions today, so the parity is what keeps the mirror from rotting into a second, different answer.
describe("netlify mirror of order-status", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    saved.billing = process.env.NEXT_PUBLIC_BILLING_ENABLED;
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
  });
  afterEach(() => {
    if (saved.billing === undefined) delete process.env.NEXT_PUBLIC_BILLING_ENABLED;
    else process.env.NEXT_PUBLIC_BILLING_ENABLED = saved.billing;
  });

  async function call(o: { id?: string; auth?: string; admin?: any }) {
    const handler = createNetlifyHandler({ getSupabaseAdmin: () => o.admin ?? admin() });
    const headers: Record<string, string> = {};
    if (o.auth !== undefined) headers.authorization = o.auth;
    const res = await handler({
      httpMethod: "GET",
      headers,
      queryStringParameters: o.id === undefined ? null : { id: o.id },
    });
    return { status: res.statusCode, headers: res.headers, body: JSON.parse(res.body) };
  }

  it("refuses without a session, with no-store", async () => {
    const res = await call({ id: "order_a" });
    expect(res.status).toBe(401);
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });

  it("is scoped to the caller: another user's paid order is not found", async () => {
    const res = await call({ id: "order_other", auth: "Bearer tok", admin: admin({ order: { user_id: "u-2", status: "paid", plan_code: "monthly" } }) });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("ORDER_NOT_FOUND");
  });

  it("reports an unpaid order as not paid", async () => {
    const res = await call({ id: "order_p", auth: "Bearer tok", admin: admin({ order: { status: "created", plan_code: "monthly" } }) });
    expect(res).toMatchObject({ status: 200, body: { status: "created", paid: false } });
  });

  it("reports a paid order with the plan name and the stored end date, like the route", async () => {
    const res = await call({
      id: "order_q",
      auth: "Bearer tok",
      admin: admin({
        order: { status: "paid", plan_code: "monthly", addon_code: null, paid_at: "2026-12-10T05:00:00Z" },
        sub: { plan_id: "monthly", current_period_end: "2027-01-09T05:00:00Z", status: "active" },
      }),
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "paid", paid: true, planName: "Monthly", periodEnd: "2027-01-09T05:00:00Z" });
  });
});
