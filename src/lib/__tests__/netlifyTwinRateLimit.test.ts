/**
 * #1098 P3: NETLIFY_TWIN_RATE_LIMIT_ENABLED puts the Next rate limits on the Netlify ticker, stats and account-delete.
 * Real _sharedRateLimit (rpc via globalThis.__mockRateLimitClient), real handlers, fake Supabase data client.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ queries: 0 }));
vi.mock("@supabase/supabase-js", () => {
  const chain = (): any => new Proxy(function () {}, {
    get: (_t, p) => (p === "then" ? (ok: (v: unknown) => void) => { db.queries++; ok({ data: [], error: null, count: 0 }); } : chain()),
    apply: () => chain(),
  });
  return { createClient: () => chain() };
});

const TWIN = "../../../netlify/functions/_twinRateLimit";
const IP = "198.51.100.7";
const ev = (ip = IP, extra: Record<string, unknown> = {}) => ({ httpMethod: "GET", headers: { "x-forwarded-for": ip }, ...extra });
const USER = { id: "user-1" };
const deleteAdmin = (user = USER) => {
  const banned = { from: () => banned, select: () => banned, eq: () => banned, maybeSingle: async () => { db.queries++; return { data: { user_id: user.id }, error: null }; } };
  return { auth: { getUser: async () => ({ data: { user }, error: null }) }, from: () => banned };
};

async function load(withoutLimiter: boolean) {
  vi.resetModules();
  if (withoutLimiter) vi.doMock(TWIN, () => ({ twinRateLimit: async () => null, twinRateLimitByIp: async () => null }));
  else vi.doUnmock(TWIN);
  const [t, s, d, twin] = await Promise.all([
    import("../../../netlify/functions/ticker"), import("../../../netlify/functions/stats"),
    import("../../../netlify/functions/account-delete"), import(TWIN),
  ]);
  return {
    ticker: (e = ev()) => t.handler(e), stats: (e = ev()) => s.handler(e),
    del: (user = USER) => d.createHandler({ getSupabaseAdmin: () => deleteAdmin(user) })({ httpMethod: "POST", headers: { authorization: "Bearer t" } }),
    twin,
  };
}

let rpc: ReturnType<typeof vi.fn>;
const rpcReturns = (v: unknown) => rpc.mockImplementation(async () => v);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-04T06:00:00Z"));
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc" });
  rpc = vi.fn(async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }));
  (globalThis as any).__mockRateLimitClient = { rpc };
  db.queries = 0;
});
afterEach(() => {
  delete process.env.NETLIFY_TWIN_RATE_LIMIT_ENABLED;
  delete (globalThis as any).__mockRateLimitClient;
  vi.useRealTimers();
});

describe("flag OFF (unset, 'false', 'TRUE', '1'): byte-identical, no limiter call", () => {
  it("each response equals the handler without the limiter", async () => {
    const base = await load(true);
    const want = [await base.ticker(), await base.stats(), await base.del()];
    const real = await load(false);
    for (const v of [undefined, "false", "TRUE", "1"]) {
      if (v === undefined) delete process.env.NETLIFY_TWIN_RATE_LIMIT_ENABLED; else process.env.NETLIFY_TWIN_RATE_LIMIT_ENABLED = v;
      expect([await real.ticker(), await real.stats(), await real.del()]).toEqual(want);
    }
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("flag ON", () => {
  beforeEach(() => { process.env.NETLIFY_TWIN_RATE_LIMIT_ENABLED = "true"; });

  it("under the limit: same response as without the limiter; Next keys and limits", async () => {
    const base = await load(true);
    const want = [await base.ticker(), await base.stats(), await base.del()];
    const real = await load(false);
    expect([await real.ticker(), await real.stats(), await real.del()]).toEqual(want);
    expect(rpc.mock.calls.map((c) => c[1])).toEqual([
      { p_key: `ticker:ip:${IP}`, p_max_requests: 60, p_window_seconds: 60 },
      { p_key: `stats:ip:${IP}`, p_max_requests: 60, p_window_seconds: 60 },
      { p_key: "account_delete:user:user-1", p_max_requests: 5, p_window_seconds: 3600 },
    ]);
  });

  it("over the limit: the Next 429 body and headers, before any data query", async () => {
    rpcReturns({ data: { allowed: false, retry_after: 17, current_count: 61 }, error: null });
    const real = await load(false);
    const [t, s, d] = [await real.ticker(), await real.stats(), await real.del()];
    for (const r of [t, s, d]) expect(r.statusCode).toBe(429);
    expect(JSON.parse(t.body)).toEqual({ error: "Rate limit exceeded. Please try again shortly.", retryAfter: 17 });
    expect(t.headers).toMatchObject({ "Content-Type": "application/json", "Retry-After": "17", "Cache-Control": "no-store" });
    expect(String(t.headers.Vary ?? "")).not.toContain("Authorization");
    expect(JSON.parse(s.body)).toEqual({ error: "Rate limit exceeded. Please try again shortly.", retryAfter: 17 });
    expect(s.headers).toMatchObject({ "Retry-After": "17", "Cache-Control": "no-store" });
    expect(s.headers.Vary.split(", ")).toEqual(expect.arrayContaining(["Origin", "Authorization"])); // CORS Vary kept
    expect(JSON.parse(d.body)).toEqual({ success: false, error: "Too many deletion requests. Please try again later.", retryAfter: 17 });
    expect(d.headers).toMatchObject({ "Content-Type": "application/json", "Retry-After": "17" });
    expect(db.queries).toBe(0); // ticker/stats data and the delete ban lookup never ran
  });

  it("limiter failure (rpc error, throw, no client): in-memory fallback like Next, never fail closed", async () => {
    for (const fail of [() => rpcReturns({ data: null, error: { message: "down" } }), () => rpc.mockRejectedValue(new Error("x")),
      () => { (globalThis as any).__mockRateLimitClient = null; }]) {
      fail();
      const real = await load(false);
      real.twin._resetTwinRateLimitStores();
      for (let i = 0; i < 5; i++) expect((await real.del()).statusCode).toBe(403); // ban result: request passed the limiter
      expect((await real.del()).statusCode).toBe(429);
      for (let i = 0; i < 60; i++) expect((await real.ticker()).statusCode).not.toBe(429);
      expect((await real.ticker()).statusCode).toBe(429);
      (globalThis as any).__mockRateLimitClient = { rpc };
    }
  });

  it("per-IP and per-user keys do not collide", async () => {
    rpcReturns({ data: null, error: { message: "down" } });
    const real = await load(false);
    real.twin._resetTwinRateLimitStores();
    for (let i = 0; i < 60; i++) await real.ticker();
    expect((await real.ticker()).statusCode).toBe(429);
    expect((await real.ticker(ev("203.0.113.1"))).statusCode).not.toBe(429); // other IP
    expect((await real.stats()).statusCode).not.toBe(429); // same IP, other route
    expect((await real.del({ id: IP })).statusCode).toBe(403); // a user id equal to the IP string
  });

  it("no event: no limit (Next skips when there is no request)", async () => {
    rpcReturns({ data: { allowed: false, retry_after: 5, current_count: 99 }, error: null });
    const real = await load(false);
    expect((await (await import("../../../netlify/functions/ticker")).handler(undefined)).statusCode).not.toBe(429);
  });
});

describe("parity with the Next versions", () => {
  it("same limit objects and registered flag", async () => {
    const { TWINS } = await import(TWIN);
    const next = await import("@/lib/api/sharedRateLimit");
    expect(TWINS.ticker.limit).toBe(next.TICKER_RATE_LIMIT);
    expect(TWINS.stats.limit).toBe(next.STATS_RATE_LIMIT);
    expect(TWINS.account_delete.limit).toBe(next.ACCOUNT_DELETE_RATE_LIMIT);
    const { getFlagDefinition } = await import("@/lib/flags/flags");
    expect(getFlagDefinition("NETLIFY_TWIN_RATE_LIMIT_ENABLED")).toMatchObject({ rule: "strict_true", defaultEnabled: false, scope: "server" });
  });
  it("the Next sources still carry the same 429 text and headers (drift guard)", () => {
    const ticker = readFileSync("src/app/api/ticker/route.ts", "utf8");
    const stats = readFileSync("src/app/api/stats/route.ts", "utf8");
    const del = readFileSync("src/lib/account/deleteHandler.ts", "utf8");
    for (const src of [ticker, stats]) {
      expect(src).toContain('error: "Rate limit exceeded. Please try again shortly."');
      expect(src).toContain('"Cache-Control": "no-store"');
    }
    expect(ticker).toContain("`ticker:ip:${clientIp}`");
    expect(stats).toContain("`stats:ip:${clientIp}`");
    expect(stats).toContain('Vary: "Authorization"');
    expect(del).toContain('error: "Too many deletion requests. Please try again later."');
    expect(del).toContain("`account_delete:user:${userId}`");
  });
});
