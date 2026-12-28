// Until 28 Dec 2026 the search route started a `check_rate_limit` round trip before the flag read and awaited it in the
// handler. Measured live that night, that round trip never answered inside its 250 ms budget on this route - the
// shared limiter fell through to its in-memory fallback every time, and the 250 ms was charged to the reader for a
// verdict nothing read. The race is deleted. These cells pin what must hold now: no round trip is issued, the limit
// applied is the one that was actually being applied (FEED_RATE_LIMIT, 180 per 60 s, per client IP), a limited caller
// is still refused with the same 429 before a single row is read, and the `ratelimit` mark says `memory` at 0 ms
// instead of claiming a call it did not make.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rpcCalls: 0,
  tablesRead: [] as string[],
  limitCalls: 0,
  limitMax: -1,
  limitWindowMs: -1,
  allowed: true,
  retryAfter: 0,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

vi.mock("@/lib/flags/flagOverrides", async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, runtimeFlagOn: async () => false };
});

// The in-memory limiter is the one that must run, and it must run at the limit it ran at before.
vi.mock("@/lib/ai/serviceHandler", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    checkRateLimit: (_key: string, _store: Map<string, any>, maxRequests: number, windowMs: number) => {
      state.limitCalls += 1;
      state.limitMax = maxRequests;
      state.limitWindowMs = windowMs;
      return { allowed: state.allowed, retryAfter: state.retryAfter, currentCount: 1 };
    },
  };
});

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    state.tablesRead.push(table);
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => Promise.resolve({ data: [], count: 0, error: null }).then(res);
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
      if (name === "check_rate_limit") state.rpcCalls += 1;
      return { data: { allowed: true, retry_after: 0, current_count: 1 }, error: null };
    },
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;
const req = () => new Request("http://localhost/api/jobs/search?q=engineer&pageSize=25");

const mark = (res: Response, name: string) =>
  (res.headers.get("server-timing") || "").split(",").map((m) => m.trim()).find((m) => m.startsWith(`${name};`)) || "";
const markMs = (res: Response, name: string) => {
  const m = /dur=(\d+)/.exec(mark(res, name));
  return m ? Number(m[1]) : -1;
};
const markDesc = (res: Response, name: string) => {
  const m = /desc="([^"]*)"/.exec(mark(res, name));
  return m ? m[1] : "";
};

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    // Not the legacy test limiter: the shared/in-memory path is the one production takes.
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.rpcCalls = 0;
  state.tablesRead = [];
  state.limitCalls = 0;
  state.limitMax = -1;
  state.limitWindowMs = -1;
  state.allowed = true;
  state.retryAfter = 0;
});

describe("the search route's IP limit costs no round trip", () => {
  it("issues no check_rate_limit RPC", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(state.rpcCalls).toBe(0);
  });

  it("applies the in-memory limit that was actually being applied, at the same numbers", async () => {
    await GET(req());
    const { FEED_RATE_LIMIT } = await import("@/lib/api/sharedRateLimit");
    expect(state.limitCalls).toBe(1);
    expect(state.limitMax).toBe(FEED_RATE_LIMIT.maxRequests);
    expect(state.limitWindowMs).toBe(FEED_RATE_LIMIT.windowSeconds * 1000);
    // The numbers the row quotes, pinned so a later change has to change this cell on purpose.
    expect(FEED_RATE_LIMIT.maxRequests).toBe(180);
    expect(FEED_RATE_LIMIT.windowSeconds).toBe(60);
  });

  it("still refuses a limited caller with the same 429, before reading a single row", async () => {
    state.allowed = false;
    state.retryAfter = 7;
    const res = await GET(req());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    expect(state.tablesRead).not.toContain("jobs");
    expect(state.rpcCalls).toBe(0);
  });

  it("reports the limiter as memory at zero, not as a call that took time", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(markDesc(res, "ratelimit")).toBe("memory");
    expect(markMs(res, "ratelimit")).toBe(0);
  });
});
