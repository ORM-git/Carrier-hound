// The rate-limit gate is local and the shared count is a record (24 Dec). These cells pin the contract that replaced the
// overlap: the gate answers without waiting on the network, a shared deny still lands (one request later), the shared
// call is still made exactly once per request, and a stalled shared store cannot slow the page.
//
// The second describe pins what the change actually guarantees, which is a ceiling and not an exact 180: two isolates
// against one shared count, a cold isolate that restarted, and a shared store that is gone.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// The verdict state lives outside the route (a route file may export only its handlers), so its reset comes
// from the module that owns it, not from the route module.
import { _resetSharedLimitVerdict } from "@/lib/api/searchSharedLimitVerdict";

const state = vi.hoisted(() => ({
  rpcCalls: 0,
  allowed: true,
  tablesRead: [] as string[],
  rpcDelayMs: 0,
  rpcHangs: false,
  rpcThrows: false,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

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
        if (state.rpcHangs) return new Promise(() => {});
        if (state.rpcThrows) throw new Error("shared store unreachable");
        if (state.rpcDelayMs > 0) await new Promise((r) => setTimeout(r, state.rpcDelayMs));
        return { data: state.allowed ? { allowed: true, retry_after: 0, current_count: 1 } : { allowed: false, retry_after: 7, current_count: 999 }, error: null };
      }
      return { data: { allowed: true, retry_after: 0, current_count: 1 }, error: null };
    },
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;
let resetVerdict: () => void;
// Captured with GET, from the same module registry: a cell that calls vi.resetModules() gets a different
// store instance, so the local-counter cells must fill the one the route under test actually reads.
let store: Map<string, any>;
const req = () => new Request("http://localhost/api/jobs/search?q=engineer&pageSize=25");

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  });
  const mod = await import("@/app/api/jobs/search/route");
  GET = mod.GET;
  resetVerdict = _resetSharedLimitVerdict;
  store = (await import("@/lib/api/sharedRateLimit")).searchRateLimitStore;
}, 30000);

beforeEach(() => {
  state.rpcCalls = 0;
  state.allowed = true;
  state.tablesRead = [];
  state.rpcDelayMs = 0;
  state.rpcHangs = false;
  state.rpcThrows = false;
  resetVerdict();
});

describe("the gate is local and the shared count is a record", () => {
  it("answers the page without waiting for the shared call", async () => {
    // The shared store hangs: before this change the page waited on it and answered nothing at all.
    state.rpcHangs = true;
    const started = Date.now();
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1000);
    // It was still asked: the record is made even when it cannot answer.
    expect(state.rpcCalls).toBe(1);
  });

  it("still makes exactly one shared call per request", async () => {
    await GET(req());
    expect(state.rpcCalls).toBe(1);
  });

  it("a shared deny lands on the next request in the same isolate, with its retry-after", async () => {
    state.allowed = false;
    // First request records the deny; the gate that answered it was the local counter, so this one is served.
    const first = await GET(req());
    expect(first.status).toBe(200);
    // Give the fire-and-forget record a tick to store its verdict.
    await new Promise((r) => setTimeout(r, 20));
    state.tablesRead = [];
    const second = await GET(req());
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBe("7");
    // And it is refused before any row is read.
    expect(state.tablesRead).not.toContain("jobs");
  });

  it("a shared allow does not block anything", async () => {
    await GET(req());
    await new Promise((r) => setTimeout(r, 20));
    const res = await GET(req());
    expect(res.status).toBe(200);
  });

  it("the local counter is the gate: a full bucket answers 429 without waiting on anything", async () => {
    const ip = "203.0.113.9";
    store.set(ip, { count: 180, resetAt: Date.now() + 60_000 });
    state.tablesRead = [];
    const res = await GET(new Request("http://localhost/api/jobs/search?q=engineer&pageSize=25", { headers: { "cf-connecting-ip": ip } }));
    expect(res.status).toBe(429);
    expect(state.tablesRead).not.toContain("jobs");
    store.delete(ip);
  });
});

describe("what the local gate actually guarantees: a ceiling, not an exact 180", () => {
  const tick = () => new Promise((r) => setTimeout(r, 20));

  it("two distinct isolates against one shared count: the deny crosses isolates, and each isolate overshoots by one", async () => {
    state.allowed = false; // the shared count has already refused this caller
    // Isolate A: its own empty counter answers this request; the deny lands on its next one.
    const aFirst = await GET(req());
    expect(aFirst.status).toBe(200);
    await tick();
    expect((await GET(req())).status).toBe(429);

    // Isolate B: a separate module instance with its own counter and no verdict yet.
    vi.resetModules();
    const B = await import("@/app/api/jobs/search/route");
    const bFirst = await B.GET(req());
    // Bounding the overshoot: the second isolate is served exactly once, not indefinitely.
    expect(bFirst.status).toBe(200);
    await tick();
    const bSecond = await B.GET(req());
    expect(bSecond.status).toBe(429);
    expect(bSecond.headers.get("retry-after")).toBe("7");
    // And it stays denied, so the overshoot is one request per isolate rather than one per request.
    expect((await B.GET(req())).status).toBe(429);
  });

  it("a restarted isolate with an empty local bucket is not an unlimited caller: the shared verdict denies it", async () => {
    state.allowed = false;
    vi.resetModules();
    const C = await import("@/app/api/jobs/search/route");
    _resetSharedLimitVerdict(); // a restart has no verdict in memory either
    // One request on a cold, empty counter while the shared verdict is in flight.
    expect((await C.GET(req())).status).toBe(200);
    await tick();
    let denied = 0;
    for (let i = 0; i < 5; i++) {
      const r = await C.GET(req());
      if (r.status === 429) denied += 1;
    }
    expect(denied).toBe(5);
    // The local counter is nowhere near its own limit, so it was the shared verdict that denied.
    const { searchRateLimitStore } = await import("@/lib/api/sharedRateLimit");
    const localCount = [...searchRateLimitStore.values()].reduce((m: number, e: any) => Math.max(m, e?.count ?? 0), 0);
    expect(localCount).toBeLessThan(10);
  });

  it("an unavailable shared store: the local counter enforces, and it is the fallback that already existed", async () => {
    state.rpcThrows = true; // the RPC rejects: no verdict can arrive
    // Under the local limit the page is served: a dead store costs the record, not the reader.
    expect((await GET(req())).status).toBe(200);
    await tick();
    // Over it, the local counter answers 429 with its own retry-after - the same in-memory path
    // checkSharedRateLimit's memoryFallback has always taken when the store is down, not a new hole.
    const ip = "203.0.113.11";
    store.set(ip, { count: 180, resetAt: Date.now() + 60_000 });
    const res = await GET(new Request("http://localhost/api/jobs/search?q=engineer&pageSize=25", { headers: { "cf-connecting-ip": ip } }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    store.delete(ip);
  });
});

describe("a concurrent burst against a cold isolate pool", () => {
  // The steady-state bound is one request of lag per isolate. A burst is not steady state: a single IP firing
  // concurrently gets a request into every isolate that spins up for it, and each of those starts with an empty
  // counter and no verdict. This cell measures how many are admitted before the first verdict lands.
  const K = 12; // cold isolates
  async function coldPool(): Promise<Array<(r: Request) => Promise<Response>>> {
    const pool: Array<(r: Request) => Promise<Response>> = [];
    for (let i = 0; i < K; i++) {
      vi.resetModules(); // a fresh module registry is a fresh isolate: its own counter, its own (empty) verdict
      const m = await import("@/app/api/jobs/search/route");
      _resetSharedLimitVerdict();
      pool.push(m.GET);
    }
    return pool;
  }

  it("is admitted once per isolate, not once per IP, then denied once the verdict lands", async () => {
    state.allowed = false; // the shared count has already refused this caller
    const pool = await coldPool();
    const burst = await Promise.all(pool.map((get) => get(req())));
    const admitted = burst.filter((r) => r.status === 200).length;
    // The number admitted before any verdict lands is the pool size, not one.
    expect(admitted).toBe(K);
    await new Promise((r) => setTimeout(r, 25));
    // After the verdicts land, every isolate in the pool denies its next request.
    const after = await Promise.all(pool.map((get) => get(req())));
    expect(after.filter((r) => r.status === 429).length).toBe(K);
  }, 30000);

  it("with the shared store failing, no verdict lands and each isolate admits its own burst", async () => {
    state.rpcThrows = true; // during ingest the shared store fails; nothing can arrive to deny
    const pool = await coldPool();
    expect((await Promise.all(pool.map((get) => get(req())))).filter((r) => r.status === 200).length).toBe(K);
    await new Promise((r) => setTimeout(r, 25));
    // Still admitted: the only enforcement left is each isolate's own counter (180 a minute per isolate).
    expect((await Promise.all(pool.map((get) => get(req())))).filter((r) => r.status === 200).length).toBe(K);
  }, 30000);
});
