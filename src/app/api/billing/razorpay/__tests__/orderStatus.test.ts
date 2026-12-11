// The pending panel's own view of the order: one of the caller's own orders, by the provider order id the
// checkout already holds. Read-only. It answers "did this order become paid", never "is this user Pro".
import { describe, it, expect, vi, beforeEach } from "vitest";

import { GET } from "@/app/api/billing/razorpay/order-status/route";

const CF_ENV = {
  NEXT_PUBLIC_BILLING_ENABLED: "true",
  NEXT_PUBLIC_SUPABASE_URL: "https://fixture.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key",
};

function admin(opts: { user?: any; order?: any; sub?: any; subError?: any } = {}) {
  const from = (table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        if (table === "payment_orders") return { data: opts.order ?? null, error: null };
        if (table === "subscriptions") return { data: opts.sub ?? null, error: opts.subError ?? null };
        return { data: null, error: null };
      },
    };
    return chain;
  };
  return {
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

  it("is scoped to the caller: someone else's order is not found", async () => {
    const res = await GET(req({ id: "order_other", auth: "Bearer tok", admin: admin({ order: null }) }));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("ORDER_NOT_FOUND");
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
