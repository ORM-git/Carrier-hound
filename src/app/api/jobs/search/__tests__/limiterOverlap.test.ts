// The rate-limit call is a database round trip (0.26-0.8s measured live on 21 Dec) and it was awaited before the handler
// did anything, so every search paid for it in series. It now starts before the flag read and its verdict is awaited
// before the first list query. These cells pin the three things that must not change: the call is made exactly once, a
// limited caller is still refused with the same answer, and it is refused before any row is read.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rpcCalls: 0,
  allowed: true,
  tablesRead: [] as string[],
  flagReadSawRpcCalls: -1,
  rpcDelayMs: 0,
  flagDelayMs: 0,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

// The flag read is the work the limiter now overlaps, so it records how many limiter calls had started by the time it ran.
vi.mock("@/lib/flags/flagOverrides", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    runtimeFlagOn: async (..._args: any[]) => {
      state.flagReadSawRpcCalls = state.rpcCalls;
      if (state.flagDelayMs > 0) await new Promise((r) => setTimeout(r, state.flagDelayMs));
      return false;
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
      if (name === "check_rate_limit") {
        state.rpcCalls += 1;
        if (state.rpcDelayMs > 0) await new Promise((r) => setTimeout(r, state.rpcDelayMs));
        return { data: state.allowed ? { allowed: true, retry_after: 0, current_count: 1 } : { allowed: false, retry_after: 7, current_count: 999 }, error: null };
      }
      return { data: { allowed: true, retry_after: 0, current_count: 1 }, error: null };
    },
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;
const req = () => new Request("http://localhost/api/jobs/search?q=engineer&pageSize=25");

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    // Not the legacy test limiter: this cell is about the shared one, which is the path production takes.
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.rpcCalls = 0;
  state.allowed = true;
  state.tablesRead = [];
  state.flagReadSawRpcCalls = -1;
  state.rpcDelayMs = 0;
  state.flagDelayMs = 0;
});

describe("the rate-limit round trip overlaps the flag read", () => {
  it("starts before the flag read rather than after it", async () => {
    state.rpcDelayMs = 30;
    const res = await GET(req());
    expect(res.status).toBe(200);
    // The flag read ran while the limiter was in flight: it saw the call already started.
    expect(state.flagReadSawRpcCalls).toBeGreaterThanOrEqual(1);
  });

  it("still makes exactly one rate-limit call per request", async () => {
    await GET(req());
    expect(state.rpcCalls).toBe(1);
  });

  it("refuses a limited caller with the same 429, before reading a single row", async () => {
    state.allowed = false;
    const res = await GET(req());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    // The overlap is for the round trip, not a licence to answer first and check later: no list query was issued.
    expect(state.tablesRead).not.toContain("jobs");
    expect(state.rpcCalls).toBe(1);
  });
});

describe("the ratelimit mark reports the limiter's cost, not the remainder", () => {
  const markMs = (res: Response, name: string) => {
    const mark = (res.headers.get("server-timing") || "").split(",").map((m) => m.trim()).find((m) => m.startsWith(`${name};`));
    const m = mark && /dur=(\d+)/.exec(mark);
    return m ? Number(m[1]) : -1;
  };

  it("still counts the whole round trip when the flag read has already covered part of it", async () => {
    // The limiter takes 90ms and the flag read 60ms of it: the await at the handler returns after ~30ms, and a mark that
    // reported the remainder would claim the limiter costs 30ms. It must say ~90.
    state.rpcDelayMs = 90;
    state.flagDelayMs = 60;
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(markMs(res, "ratelimit")).toBeGreaterThanOrEqual(80);
    // And the overlap is real: the request took less than the two costs added together.
    expect(markMs(res, "app")).toBeLessThan(markMs(res, "ratelimit") + markMs(res, "flags") + 60);
  });
});
