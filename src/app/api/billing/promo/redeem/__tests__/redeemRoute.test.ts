/**
 * Promo redeem route (full-grant codes): auth, rate limit, full-grant only, the zero-amount order row, and the
 * grant landing through the same RPC a paid order uses. Nothing here touches Razorpay.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  rl: null as any,
  validate: null as any,
  pricing: null as any,
  insertError: null as any,
  rpcResult: null as any,
  rpcError: null as any,
  counts: null as any,
  settled: null as any,
  logs: [] as any[],
}));

vi.mock("@/lib/ai/serviceHandler", () => ({ getRuntimeEnv: (n: string, env?: any) => env?.[n] }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: vi.fn(() => undefined) }));
vi.mock("@/lib/api/sharedRateLimit", () => ({ checkSharedRateLimitStrict: (...a: unknown[]) => state.rl(...a) }));
vi.mock("@/lib/billing/quota", () => ({ resolveOrderPricing: vi.fn(() => state.pricing) }));
vi.mock("@/lib/billing/promoCodes", () => ({ validatePromoForOrder: (...a: unknown[]) => state.validate(...a) }));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({
  createLogger: () => {
    const l: any = {
      error: (msg: any, meta?: any) => state.logs.push({ level: "error", msg, meta }),
      warn: (msg: any, meta?: any) => state.logs.push({ level: "warn", msg, meta }),
      info: vi.fn(),
    };
    l.child = () => l;
    return l;
  },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => { throw new Error("inject deps"); }) }));

import { POST } from "@/app/api/billing/promo/redeem/route";

const inserts: any[] = [];
const updates: any[] = [];
const rpcCalls: any[] = [];

function makeAdmin() {
  return {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: "u1" } }, error: null })) },
    from: (table: string) => ({
      insert: (row: any) => {
        inserts.push({ table, row });
        return {
          select: () => ({
            maybeSingle: async () => ({ data: state.insertError ? null : { id: "o1" }, error: state.insertError }),
          }),
        };
      },
      update: (patch: any) => {
        const chain: any = {
          eq: () => chain,
          in: () => chain,
          then: (resolve: any) => Promise.resolve({ data: null, error: null }).then(resolve),
        };
        updates.push({ table, patch });
        return chain;
      },
      select: () => {
        const chain: any = {
          eq: () => chain,
          in: async () => ({ count: state.counts, error: null }),
          maybeSingle: async () => state.settled,
        };
        return chain;
      },
    }),
    rpc: async (name: string, args: any) => {
      rpcCalls.push({ name, args });
      return { data: state.rpcResult, error: state.rpcError };
    },
  };
}

function call(body: any, headers: Record<string, string> = { authorization: "Bearer t" }, env: any = { NEXT_PUBLIC_BILLING_ENABLED: "true" }) {
  const req = new Request("https://x.test/api/billing/promo/redeem", { method: "POST", headers, body: JSON.stringify(body) });
  (req as any).__testDeps = { env, getSupabaseAdmin: () => makeAdmin() };
  return POST(req);
}

beforeEach(() => {
  inserts.length = 0; updates.length = 0; rpcCalls.length = 0; state.logs.length = 0;
  state.rl = vi.fn(async () => ({ allowed: true, source: "db" }));
  state.pricing = { type: "plan", code: "monthly", amount_paise: 79900, currency: "INR" };
  state.validate = vi.fn(async () => ({ ok: true, promoId: "p1", percent: 100, regularPaise: 79900, amountPaise: 0, maxRedemptions: 10, openOrder: null }));
  state.insertError = null;
  state.rpcResult = { success: true };
  state.rpcError = null;
  state.counts = 1;
  state.settled = { data: { status: "failed" }, error: null };
});

describe("promo redeem route", () => {
  it("503 when billing is disabled", async () => {
    expect((await call({}, { authorization: "Bearer t" }, {})).status).toBe(503);
  });

  it("401 without a bearer token", async () => {
    expect((await call({ code: "BANANA100" }, {})).status).toBe(401);
  });

  it("refuses a code that is not a full grant, and writes nothing", async () => {
    state.validate = vi.fn(async () => ({ ok: true, promoId: "p1", percent: 40, regularPaise: 79900, amountPaise: 47940, maxRedemptions: null, openOrder: null }));
    const res = await call({ code: "CM-AAAA", planCode: "monthly" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PROMO_NOT_FULL");
    expect(inserts).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
  });

  it("still refuses when the amount is zero but the code is not a full grant", async () => {
    // Pins the percent condition itself: a zero amount alone must not be enough to redeem here.
    state.validate = vi.fn(async () => ({ ok: true, promoId: "p1", percent: 40, regularPaise: 0, amountPaise: 0, maxRedemptions: null, openOrder: null }));
    const res = await call({ code: "CM-ZERO", planCode: "monthly" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PROMO_NOT_FULL");
    expect(inserts).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
  });

  it("passes a validator refusal through with its own code", async () => {
    state.validate = vi.fn(async () => ({ ok: false, status: 409, code: "PROMO_EXHAUSTED" }));
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PROMO_EXHAUSTED");
    expect(inserts).toHaveLength(0);
  });

  it("writes the zero-amount order row with the code, then grants through fulfil_payment_order", async () => {
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ granted: true, plan: "monthly", percent: 100 });
    expect(inserts).toHaveLength(1);
    expect(inserts[0].table).toBe("payment_orders");
    expect(inserts[0].row).toMatchObject({
      user_id: "u1", provider: "promo", plan_code: "monthly", amount_paise: 0, status: "created", promo_code_id: "p1", mode: "live",
    });
    expect(String(inserts[0].row.provider_order_id)).toMatch(/^promo_p1_/);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].name).toBe("fulfil_payment_order");
    expect(rpcCalls[0].args).toMatchObject({ p_user_id: "u1", p_expected_mode: "live" });
    expect(rpcCalls[0].args.p_provider_order_id).toBe(inserts[0].row.provider_order_id);
  });

  it("refuses over the cap before granting anything, and frees the row it wrote", async () => {
    state.counts = 11; // one more than the row's cap of 10
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PROMO_EXHAUSTED");
    expect(rpcCalls).toHaveLength(0);
    expect(updates[0].patch).toEqual({ status: "failed" });
  });

  it("marks the row failed and answers 502 when the grant fails, so nothing half-grants", async () => {
    state.rpcResult = { success: false, code: "INVALID_PROVIDER" };
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("GRANT_FAILED");
    expect(updates).toHaveLength(1);
    expect(updates[0].patch).toEqual({ status: "failed" });
  });

  it("says the grant failed rather than that the code is invalid, and logs what the database said", async () => {
    // The shape that cost the owner twenty minutes on 18 Dec: BANANA100 was valid, the order row was written,
    // and the grant was rejected by subscriptions_provider_check. The reader was told the code could not be
    // applied, which was false. A valid code that fails to grant must say so.
    state.rpcError = {
      code: "23514",
      message: 'new row for relation "subscriptions" violates check constraint "subscriptions_provider_check"',
      details: "Failing row contains (…, promo, monthly, …).",
      hint: null,
    };
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.code).toBe("GRANT_FAILED");
    expect(body.error).not.toBe("This promo code cannot be applied");
    expect(String(body.error)).toMatch(/code was accepted/i);
    expect(String(body.error)).toMatch(/unlocking Pro failed/i);

    const logged = state.logs.find((l: any) => l.msg === "promo redeem fulfil failed");
    expect(logged).toBeTruthy();
    expect(logged.meta.dbCode).toBe("23514");
    expect(String(logged.meta.dbMessage)).toContain("subscriptions_provider_check");
    expect(logged.meta.code).toBe("unknown"); // no function-level code: the database itself refused
  });

  it("answers granted when the grant committed but its reply was lost", async () => {
    state.rpcResult = null;
    state.rpcError = { code: "", message: "TypeError: fetch failed" };
    state.settled = { data: { status: "paid" }, error: null };
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ granted: true, plan: "monthly", percent: 100 });
  });

  it("still answers 502 when the reply was lost and the order cannot be read back as paid", async () => {
    state.rpcResult = null;
    state.rpcError = { code: "", message: "TypeError: fetch failed" };
    for (const settled of [{ data: { status: "failed" }, error: null }, { data: null, error: { code: "", message: "fetch failed" } }]) {
      state.settled = settled;
      const res = await call({ code: "BANANA100", planCode: "monthly" });
      expect(res.status).toBe(502);
      expect((await res.json()).code).toBe("GRANT_FAILED");
    }
  });

  it("takes the function's own refusal as final, whatever the order row says", async () => {
    state.rpcResult = { success: false, code: "MODE_MISMATCH" };
    state.settled = { data: { status: "paid" }, error: null };
    expect((await call({ code: "BANANA100", planCode: "monthly" })).status).toBe(502);
  });

  it("logs the function's own refusal code, and never the database details", async () => {
    state.rpcResult = { success: false, code: "INVALID_PROVIDER" };
    state.rpcError = { code: "23514", message: "violates check constraint", details: "Failing row contains (user 4ed2e6c4, promo p1).", hint: null };
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(502);
    const logged = state.logs.find((l: any) => l.msg === "promo redeem fulfil failed");
    expect(logged.meta.code).toBe("INVALID_PROVIDER");
    // Details carry row values; the log must not have them.
    expect(logged.meta.dbDetails).toBeUndefined();
    expect(JSON.stringify(logged.meta)).not.toContain("4ed2e6c4");
    expect(logged.meta.dbCode).toBe("23514");
  });

  it("refuses a second promo order on the same account (unique index)", async () => {
    state.insertError = { code: "23505", message: "duplicate key" };
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PROMO_FIRST_PAYMENT_ONLY");
    expect(rpcCalls).toHaveLength(0);
  });

  it("rate limits per user on both windows, before any write", async () => {
    await call({ code: "BANANA100", planCode: "monthly" });
    const keys = state.rl.mock.calls.map((c: any[]) => c[0]);
    expect(keys).toEqual(["promo_redeem_m:user:u1", "promo_redeem_h:user:u1"]);
  });

  it("429 when limited", async () => {
    state.rl = vi.fn(async () => ({ allowed: false, source: "db", retryAfter: 7 }));
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("7");
  });

  it("503 fail closed when the limiter is unavailable", async () => {
    state.rl = vi.fn(async () => ({ allowed: false, source: "unavailable" }));
    expect((await call({ code: "BANANA100", planCode: "monthly" })).status).toBe(503);
  });

  it("reuses the reader's open promo order instead of writing a second one", async () => {
    state.validate = vi.fn(async () => ({
      ok: true, promoId: "p1", percent: 100, regularPaise: 79900, amountPaise: 0, maxRedemptions: 10,
      openOrder: { provider_order_id: "promo_p1_existing", amount_paise: 0, currency: "INR", mode: "live", plan_code: "monthly" },
    }));
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(200);
    expect(inserts).toHaveLength(0);
    expect(rpcCalls[0].args.p_provider_order_id).toBe("promo_p1_existing");
  });
});
