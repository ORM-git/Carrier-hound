import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { _resetSharedLimitVerdict } from "@/lib/api/searchSharedLimitVerdict";

// Route level: on a preview host with the right token the per-IP limiter is skipped; without the token the
// same request still gets 429 from the limiter. The shared limiter store is mocked to always say "over limit".

const seen = vi.hoisted(() => ({ limiterCalls: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(_t: string) {
    const b: any = new Proxy({}, {
      get(_x, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: [], count: 0, error: null }).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async (name: string) => {
      if (name === "check_rate_limit") {
        seen.limiterCalls++;
        return { data: { allowed: false, retry_after: 7, current_count: 999 }, error: null };
      }
      return { data: [], error: null };
    },
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const TOKEN = "r".repeat(48);
const PREVIEW = "abc123.carrier-hound.pages.dev";
const ROUTES = [
  { name: "stats", path: "/api/stats", load: () => import("@/app/api/stats/route") },
  { name: "search", path: "/api/jobs/search", load: () => import("@/app/api/jobs/search/route") },
  { name: "recommended", path: "/api/jobs/recommended", load: () => import("@/app/api/jobs/recommended/route") },
] as const;

const handlers: Record<string, (r: Request) => Promise<Response>> = {};
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    LOADTEST_BYPASS_TOKEN: TOKEN,
  });
  delete process.env.__CAREERMONKE_LEGACY_RATE_LIMIT;
  for (const r of ROUTES) handlers[r.name] = (await r.load()).GET as any;
}, 60000);
beforeEach(() => { seen.limiterCalls = 0; _resetSharedLimitVerdict(); });

describe.each(ROUTES)("$name route load-test bypass", ({ name, path }) => {
  const call = (host: string, headers: Record<string, string> = {}) =>
    handlers[name](new Request(`https://${host}${path}`, { headers: { "cf-connecting-ip": `203.0.113.${name.length}`, ...headers } }));

  /**
   * "The limiter applies" for the search route means the shared deny has landed, which happens on the request after
   * the one that triggered it (24 Dec). So a cell that asserts a 429 makes one call to let the verdict arrive, then
   * asserts on the next one. The other two routes still deny the same request they check.
   */
  const denied = async (host: string, headers: Record<string, string> = {}) => {
    if (name !== "search") return call(host, headers);
    await call(host, headers);
    await new Promise((r) => setTimeout(r, 10));
    return call(host, headers);
  };

  it("without the token the limiter still returns 429 with Retry-After", async () => {
    const res = await denied(PREVIEW);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    expect(seen.limiterCalls).toBeGreaterThan(0);
  });

  // The lag must be exactly one request: not alternating admit-deny, and not "the first request of every window".
  // A cell that only checked the first two could not tell those apart, and an alternating bug would double the
  // effective ceiling while looking correct.
  (name === "search" ? it : it.skip)("a shared deny admits exactly one request, then denies every one after it", async () => {
    const first = await call(PREVIEW);
    expect(first.status).not.toBe(429);
    // The record is written fire-and-forget; let its promise settle before the next request reads it.
    await new Promise((r) => setTimeout(r, 10));
    const second = await call(PREVIEW);
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBe("7");
    const third = await call(PREVIEW);
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBe("7");
    const fourth = await call(PREVIEW);
    expect(fourth.status).toBe(429);
  });
  it("a wrong token on a preview host still gets 429", async () => {
    const res = await denied(PREVIEW, { "x-loadtest-token": "w".repeat(48) });
    expect(res.status).toBe(429);
  });
  it("the right token on a production host still gets 429", async () => {
    for (const host of ["careermonke.com", "carrier-hound.pages.dev"]) {
      const res = await denied(host, { "x-loadtest-token": TOKEN });
      expect(res.status).toBe(429);
    }
  });
  it("the right token on a preview host skips the limiter", async () => {
    const res = await call(PREVIEW, { "x-loadtest-token": TOKEN });
    expect(res.status).not.toBe(429);
    expect(seen.limiterCalls).toBe(0);
  });
});
