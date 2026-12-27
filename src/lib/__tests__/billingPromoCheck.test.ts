/** Promo check route (display only): auth, rate limit, uniform failures, price preview. */
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ rl: null as any, validate: null as any, pricing: null as any }));
vi.mock("@/lib/ai/serviceHandler", () => ({ getRuntimeEnv: (n: string, env?: any) => env?.[n] }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: vi.fn(() => undefined) }));
vi.mock("@/lib/api/sharedRateLimit", () => ({ checkSharedRateLimitStrict: (...a: unknown[]) => state.rl(...a) }));
vi.mock("@/lib/billing/quota", () => ({ resolveOrderPricing: vi.fn(() => state.pricing) }));
vi.mock("@/lib/billing/promoCodes", () => ({ validatePromoForOrder: (...a: unknown[]) => state.validate(...a) }));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({
  createLogger: () => { const l: any = { error: vi.fn(), warn: vi.fn(), info: vi.fn() }; l.child = () => l; return l; },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => { throw new Error("inject deps"); }) }));

import { POST } from "@/app/api/billing/promo/check/route";

const admin = { auth: { getUser: vi.fn(async () => ({ data: { user: { id: "u1" } }, error: null })) } };
function call(body: any, headers: Record<string, string> = { authorization: "Bearer t" }, env: any = { NEXT_PUBLIC_BILLING_ENABLED: "true" }) {
  const req = new Request("https://x.test/api/billing/promo/check", { method: "POST", headers, body: JSON.stringify(body) });
  (req as any).__testDeps = { env, getSupabaseAdmin: () => admin };
  return POST(req);
}

beforeEach(() => {
  state.rl = vi.fn(async () => ({ allowed: true, source: "db" }));
  state.pricing = { code: "monthly", amountPaise: 79900 };
  state.validate = vi.fn(async () => ({ ok: true, percent: 40, regularPaise: 79900, amountPaise: 47900 }));
});

describe("promo check route", () => {
  it("503 when billing disabled", async () => { expect((await call({}, undefined, {})).status).toBe(503); });
  it("401 without bearer", async () => { expect((await call({ code: "X" }, {})).status).toBe(401); });
  it("returns the discounted price, no db write", async () => {
    const res = await call({ code: "CM-AAAA", planCode: "monthly" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, percent: 40, plan: "monthly", regularPaise: 79900, discountedPaise: 47900 });
  });
  it("returns a 100% full grant at zero without running it through the discount arithmetic", async () => {
    state.validate = vi.fn(async () => ({ ok: true, promoId: "p1", percent: 100, regularPaise: 79900, amountPaise: 0 }));
    const res = await call({ code: "BANANA100", planCode: "monthly" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, percent: 100, regularPaise: 79900, discountedPaise: 0 });
  });

  it("rate limits per user (minute and hour keys)", async () => {
    await call({ code: "CM-AAAA" });
    const keys = state.rl.mock.calls.map((c: any[]) => c[0]);
    expect(keys).toEqual(["promo_check_m:user:u1", "promo_check_h:user:u1"]);
  });
  it("429 when limited", async () => {
    state.rl = vi.fn(async () => ({ allowed: false, source: "db", retryAfter: 5 }));
    const res = await call({ code: "CM-AAAA" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("5");
  });
  it("503 fail closed when limiter unavailable", async () => {
    state.rl = vi.fn(async () => ({ allowed: false, source: "unavailable" }));
    expect((await call({ code: "CM-AAAA" })).status).toBe(503);
  });
  it("400 on unknown plan", async () => {
    state.pricing = null;
    expect((await call({ code: "CM-AAAA", planCode: "zzz" })).status).toBe(400);
  });
  it("passes validator failure through with one generic message", async () => {
    state.validate = vi.fn(async () => ({ ok: false, status: 422, code: "PROMO_INVALID" }));
    const res = await call({ code: "nope" });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "This promo code cannot be applied", code: "PROMO_INVALID" });
  });
});
