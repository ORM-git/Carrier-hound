import { describe, it, expect } from "vitest";
import { getOwnedPlan, planRefusal, eligibilityMap } from "@/lib/billing/planEligibility";
import { GET } from "@/app/api/billing/plan-eligibility/route";

const FUTURE = new Date(Date.now() + 5 * 864e5).toISOString();
const PAST = new Date(Date.now() - 864e5).toISOString();
const sub = (o: Record<string, unknown>) => ({ plan_id: "monthly", status: "active", current_period_end: FUTURE, ...o });
const admin = (row: any, error: any = null) => ({
  from: () => { const b: any = { select: () => b, eq: () => b, order: () => b, limit: () => b, maybeSingle: async () => ({ data: row, error }) }; return b; },
});

describe("purchase matrix", () => {
  const cases: Array<[string | null, Record<string, boolean>]> = [
    [null, { weekly: true, monthly: true, quarterly: true }],
    ["weekly", { weekly: false, monthly: true, quarterly: true }],
    ["monthly", { weekly: false, monthly: false, quarterly: true }],
    ["quarterly", { weekly: false, monthly: false, quarterly: false }],
  ];
  it.each(cases)("owned %s", (owned, expected) => {
    const m = eligibilityMap(owned ? { code: owned as any, expiresAt: FUTURE } : null);
    expect(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.purchasable]))).toEqual(expected);
  });
  it("reasons: same plan vs lower plan", () => {
    expect(planRefusal({ code: "monthly", expiresAt: FUTURE }, "monthly")).toBe("PLAN_ALREADY_OWNED");
    expect(planRefusal({ code: "quarterly", expiresAt: FUTURE }, "weekly")).toBe("PLAN_DOWNGRADE");
    expect(planRefusal({ code: "weekly", expiresAt: FUTURE }, "quarterly")).toBeNull();
  });
});

describe("getOwnedPlan", () => {
  it("active and trialing with a future end are owned; legacy ids map like quota", async () => {
    expect(await getOwnedPlan(admin(sub({})), "u")).toMatchObject({ ok: true, plan: { code: "monthly" } });
    expect(await getOwnedPlan(admin(sub({ plan_id: "quarterly", status: "trialing" })), "u")).toMatchObject({ plan: { code: "quarterly" } });
    expect(await getOwnedPlan(admin(sub({ plan_id: "domestic_monthly_199" })), "u")).toMatchObject({ plan: { code: "monthly" } });
  });
  it("expired, cancelled, past-due, or no row means nothing owned", async () => {
    // "no end" left this list on 30 Dec 2026: a row with no period end is now classified rather than failed, and the
    // answer depends on what kind of row it is - see the cell below.
    for (const row of [sub({ current_period_end: PAST }), sub({ status: "cancelled" }), sub({ status: "in_grace_period" }), null]) {
      expect(await getOwnedPlan(admin(row), "u")).toEqual({ ok: true, plan: null });
    }
  });
  it("a manual grant with no period end owns its plan, with no expiry", async () => {
    // The defect this card fixes: a comped reader was told they owned nothing, so every plan was offered to them.
    expect(await getOwnedPlan(admin(sub({ current_period_end: null, provider: "manual" })), "u")).toEqual({
      ok: true,
      plan: { code: "monthly", expiresAt: null },
    });
  });
  it("a provider subscription with no period end is broken, and nothing is sold", async () => {
    // Not "owns nothing" either: a paid row that lost its period is a fault, and the route fails closed.
    const out = await getOwnedPlan(admin(sub({ current_period_end: null, provider: "razorpay", customer_id: "cus_1" })), "u");
    expect(out.ok).toBe(false);
    expect(!out.ok && out.broken).toBe(true);
  });
  it("a read error fails closed", async () => {
    expect(await getOwnedPlan(admin(null, { message: "x" }), "u")).toEqual({ ok: false });
    expect(await getOwnedPlan({ from: () => { throw new Error("boom"); } }, "u")).toEqual({ ok: false });
  });
});

function call(row: any, opts: { user?: any; err?: any } = {}) {
  const req: any = new Request("https://x.test/api/billing/plan-eligibility", { headers: { Authorization: "Bearer t" } });
  req.__testDeps = {
    env: { NEXT_PUBLIC_BILLING_ENABLED: "true" },
    getSupabaseAdmin: () => ({ ...admin(row, opts.err ?? null), auth: { getUser: async () => (opts.user === null ? { data: { user: null }, error: { message: "bad" } } : { data: { user: { id: "u1" } }, error: null }) } }),
    checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
  };
  return GET(req);
}

describe("GET /api/billing/plan-eligibility", () => {
  it("monthly owner: only quarterly purchasable, plan and expiry returned, no-store", async () => {
    const res = await call(sub({}));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const j = await res.json();
    expect(j.currentPlan).toMatchObject({ code: "monthly", expiresAt: FUTURE });
    expect(j.plans.weekly).toEqual({ purchasable: false, reason: "PLAN_DOWNGRADE", upgrade: false });
    expect(j.plans.monthly).toEqual({ purchasable: false, reason: "PLAN_ALREADY_OWNED", upgrade: false });
    expect(j.plans.quarterly).toEqual({ purchasable: true, reason: null, upgrade: true });
  });
  it("free user: all purchasable, currentPlan null; bad session 401; lookup error 503", async () => {
    const j = await (await call(null)).json();
    expect(j.currentPlan).toBeNull();
    expect(Object.values(j.plans).every((p: any) => p.purchasable && !p.upgrade)).toBe(true);
    expect((await call(null, { user: null })).status).toBe(401);
    expect((await call(null, { err: { message: "x" } })).status).toBe(503);
  });
});

describe("GET /api/billing/plan-eligibility: paidBefore", () => {
  const read = async (orders: any[] | null) => {
    const wanted: Record<string, unknown> = {};
    const table = (name: string) => {
      const q: any = {
        select: () => q, order: () => q, limit: () => q,
        eq: (k: string, v: unknown) => { if (name === "payment_orders") wanted[k] = v; return q; },
        maybeSingle: async () => ({ data: null, error: null }),
        then: (ok: any) => Promise.resolve(orders ? { data: orders.filter((o) => o.user_id === wanted.user_id && o.status === wanted.status), error: null } : { data: null, error: { message: "down" } }).then(ok),
      };
      return q;
    };
    const req: any = new Request("https://x.test/api/billing/plan-eligibility", { headers: { Authorization: "Bearer t" } });
    req.__testDeps = {
      env: { NEXT_PUBLIC_BILLING_ENABLED: "true" },
      getSupabaseAdmin: () => ({ from: table, auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) } }),
      checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
    };
    const res = await GET(req);
    return [res.status, (await res.json()).paidBefore];
  };
  it("is true only for the reader's own paid order, and an unread table is a 503", async () => {
    expect(await read([{ user_id: "u1", status: "paid" }])).toEqual([200, true]);
    expect(await read([{ user_id: "u1", status: "created" }, { user_id: "u2", status: "paid" }])).toEqual([200, false]);
    expect(await read(null)).toEqual([503, undefined]);
  });
});

describe("subscription route guard (Next + Netlify)", () => {
  it("both refuse same/lower plans via planRefusal, only for a live subscription with a plan_id, before reuse/creation", async () => {
    const fs = await import("node:fs");
    for (const f of ["src/app/api/billing/razorpay/subscription/route.ts", "netlify/functions/billing-razorpay-subscription.ts"]) {
      const src = fs.readFileSync(f, "utf8");
      expect(src).toContain("planRefusal(");
      expect(src).toContain("isLiveOrTrialing && typeof existingSub?.plan_id");
      expect(src).toContain('existingSub?.status === "trialing"');
      expect(src).toContain("plan_id")
      expect(src.indexOf("planRefusal(")).toBeLessThan(src.indexOf("reuseResponse = async"));
    }
  });
});
