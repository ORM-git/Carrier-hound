// The feed's prepool cache (23 Dec): the four reads a signed-in request makes before it can rank - entitlement, the
// preferences row, and the two resume doors - cached together. The point of the change is that the SECOND request
// issues no prepool reads at all, and that is what this file pins; the module's own cells are in
// src/lib/jobs/__tests__/feedPrepoolCache.test.ts and prove only that the cache works, not that the route uses it.
//
// Mocked Supabase and an in-memory Redis adapter; never a network, a credential or a real cache.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { isCompanyMarkRead } from "./jobsReadLabel";
import { PREPOOL_NAMESPACE, keysIn } from "./redisCallLog";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  tableReads: [] as string[],
  redis: new Map<string, string>(),
  // The real adapter expires entries in the store, not in the caller, so the mock has to honour the TTL or a cell
  // about expiry tests nothing. Keyed to Date.now(), which the fake timers control.
  expiresAt: new Map<string, number>(),
  redisCalls: [] as string[],
  redisThrows: false,
  // The limiter cells (23 Dec): the check is a Supabase RPC and used to be awaited before anything else.
  rpcCalls: 0,
  rateAllowed: true,
  rpcBeforeFirstTableRead: -1,
  rpcPending: false,
  tableReadWhileRpcPending: false,
  rpcDelayMs: 40,
  // The adapter the factory hands back. False is the shape a deployment with no Redis credentials gets: every read a
  // miss, every write discarded, and no error anywhere - the state the live check could not distinguish from a bug.
  redisEnabled: true,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    const run = () => {
      state.tableReads.push(table);
      if (state.rpcBeforeFirstTableRead < 0) state.rpcBeforeFirstTableRead = state.rpcCalls;
      if (state.rpcPending) state.tableReadWhileRpcPending = true;
      let data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      data.sort((a, b) => {
        for (const o of orders) {
          if (a[o.col] === b[o.col]) continue;
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      if (range) data = data.slice(range[0], range[1] + 1);
      return { data, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => (isCompanyMarkRead(cols), b);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        if (prop === "rpc") return (name: string) => {
          if (name === "check_rate_limit") {
            state.rpcCalls += 1;
            return Promise.resolve({
              data: state.rateAllowed
                ? { allowed: true, retry_after: 0, current_count: 1 }
                : { allowed: false, retry_after: 7, current_count: 999 },
              error: null,
            });
          }
          return Promise.resolve({ data: null, error: null });
        };
        return () => b;
      },
    });
    return b;
  }
  const users: Record<string, string> = { "tok-a": "u1", "tok-b": "u2" };
  const client = {
    auth: { getUser: async (t: string) => (users[t] ? { data: { user: { id: users[t], email: `${users[t]}@example.com`, user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
    // The rate limiter calls the client directly, not a table builder: `check_rate_limit` is an RPC.
    rpc: async (name: string) => {
      if (name === "check_rate_limit") {
        state.rpcCalls += 1;
        state.rpcPending = true;
        if (state.rpcDelayMs > 0) await new Promise((r) => setTimeout(r, state.rpcDelayMs));
        state.rpcPending = false;
        return {
          data: state.rateAllowed
            ? { allowed: true, retry_after: 0, current_count: 1 }
            : { allowed: false, retry_after: 7, current_count: 999 },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => ({
    get: async (k: string) => {
      state.redisCalls.push(`get ${k}`);
      if (state.redisThrows) throw new Error("redis down");
      const exp = state.expiresAt.get(k);
      if (exp !== undefined && Date.now() >= exp) {
        state.redis.delete(k);
        state.expiresAt.delete(k);
        return null;
      }
      return state.redis.get(k) ?? null;
    },
    set: async (k: string, v: string, opts?: { exSeconds?: number }) => {
      state.redisCalls.push(`set ${k}`);
      if (state.redisThrows) throw new Error("redis down");
      state.redis.set(k, v);
      if (opts?.exSeconds) state.expiresAt.set(k, Date.now() + opts.exSeconds * 1000);
      return true;
    },
    del: async (k: string) => {
      state.redisCalls.push(`del ${k}`);
      if (state.redisThrows) throw new Error("redis down");
      return state.redis.delete(k);
    },
    incr: async () => null,
    isEnabled: () => state.redisEnabled,
  }),
}));

const NOW = new Date("2026-12-01T09:00:00.000Z");
const job = (id: string, title: string, daysAgo: number) => ({
  id, title, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  location: "Bengaluru, India", country_code: "IN", country: "India", salary_min: 100000, salary_max: 120000, currency: "USD",
  salary_period: "year", salary_text: "$100k - $120k", source_type: "direct", source: "direct", status: "active", is_active: true,
  posted_at: new Date(NOW.getTime() - daysAgo * 864e5).toISOString(), created_at: new Date(NOW.getTime() - daysAgo * 864e5).toISOString(),
});
const JOBS = [job("a", "Frontend Developer", 1), job("b", "Senior Frontend Engineer", 2), job("c", "React Developer", 3)];

/** The prepool reads, by the tables they touch. Entitlement is `subscriptions`; preferences and the resume doors are
 *  their own tables. The pool and hydration reads are excluded because they are not what this cache covers. */
const PREPOOL_TABLES = ["subscriptions", "user_preferences", "onboarding_profiles", "candidate_profiles", "resumes"];
const prepoolReads = () => state.tableReads.filter((t) => PREPOOL_TABLES.includes(t));

let GET: (r: Request) => Promise<Response>;
const call = async (token = "tok-a") => {
  const res = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=3", { headers: { Authorization: `Bearer ${token}` } }));
  const timing = res.headers.get("server-timing") ?? res.headers.get("Server-Timing") ?? "";
  return { status: res.status, viewer: res.headers.get("x-cm-viewer"), timing, body: await res.json() };
};

const subscription = (userId: string, status: string) => ({
  user_id: userId, status, plan_id: "pro", current_period_end: new Date(NOW.getTime() + 30 * 864e5).toISOString(), created_at: NOW.toISOString(),
});

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  delete process.env.TIER_CONTINUATION_ENABLED;
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.tableReads = [];
  state.redis.clear();
  state.expiresAt.clear();
  state.redisCalls = [];
  state.redisThrows = false;
  state.redisEnabled = true;
  state.rpcCalls = 0;
  state.rateAllowed = true;
  state.rpcBeforeFirstTableRead = -1;
  state.rpcPending = false;
  state.tableReadWhileRpcPending = false;
  state.rpcDelayMs = 40;
  state.tables = {
    jobs: JOBS,
    jobs_public: JOBS,
    subscriptions: [subscription("u1", "active")],
    user_preferences: ["u1", "u2"].map((user_id) => ({ user_id, roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] })),
  };
});
afterEach(() => { vi.useRealTimers(); });

describe("the feed's prepool cache", () => {
  it("the second request for the same reader issues no prepool reads at all", async () => {
    const first = await call("tok-a");
    expect(first.status).toBe(200);
    const firstReads = prepoolReads();
    expect(firstReads.length).toBeGreaterThan(0);
    state.tableReads = [];
    const second = await call("tok-a");
    expect(second.status).toBe(200);
    // The whole point: entitlement, preferences and the resume doors all come from the cache, so the second request
    // touches none of those tables. The pool and hydration reads still happen - they are not cached here.
    expect(prepoolReads()).toEqual([]);
    expect(second.body.jobs.length).toBe(first.body.jobs.length);
  }, 30000);

  it("one reader's cache is never another reader's answer", async () => {
    await call("tok-a");
    state.tableReads = [];
    const other = await call("tok-b");
    expect(other.status).toBe(200);
    // u2 has no subscription row, so this request must read `subscriptions` itself rather than inherit u1's Pro.
    expect(prepoolReads()).toContain("subscriptions");
    expect(state.redisCalls.some((c) => c.startsWith("get cm:prepool:ent:v1:u2"))).toBe(true);
  }, 30000);

  it("entitlement expires on its own 45 seconds and the profile does not", async () => {
    await call("tok-a");
    state.tableReads = [];
    vi.setSystemTime(new Date(NOW.getTime() + 50_000));
    await call("tok-a");
    const reads = prepoolReads();
    // Past the entitlement TTL the entitlement is read again...
    expect(reads).toContain("subscriptions");
    // ...while the profile, on its 300s TTL, is still served from the cache.
    expect(reads).not.toContain("user_preferences");
  }, 30000);

  it("a cache that throws is a miss, and the request still serves from the database", async () => {
    state.redisThrows = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const res = await call("tok-a");
    expect(res.status).toBe(200);
    expect(prepoolReads().length).toBeGreaterThan(0);
    warn.mockRestore();
  }, 30000);

  // The pair the design turns on, in both directions. An upgrade that does not show costs a paying reader their
  // feature; a cancellation that does not show costs the owner revenue. Neither may wait out the TTL.
  it("an upgrade shows on the next request once the cache is invalidated", async () => {
    state.tables.subscriptions = []; // Free at first
    const before = await call("tok-a");
    expect(before.status).toBe(200);
    expect(before.viewer).toBe("free");
    // The plan changes in the database. Until the write path invalidates, the cached Free answer stands - that is the
    // 45 seconds the invalidation exists to remove, and asserting it here is what makes the next step mean something.
    state.tables.subscriptions = [subscription("u1", "active")];
    const stillFree = await call("tok-a");
    expect(stillFree.status).toBe(200);
    expect(stillFree.viewer).toBe("free");
    // Now the write path's invalidation runs, and the very next request must see Pro.
    const { invalidateFeedPrepool } = await import("@/lib/jobs/feedPrepoolCache");
    await invalidateFeedPrepool("u1");
    state.tableReads = [];
    const after = await call("tok-a");
    expect(after.status).toBe(200);
    expect(after.viewer).toBe("pro");
    expect(prepoolReads()).toContain("subscriptions");
  }, 30000);

  it("a cancellation shows on the next request once the cache is invalidated", async () => {
    const proFirst = await call("tok-a");
    expect(proFirst.status).toBe(200);
    expect(proFirst.viewer).toBe("pro");
    state.tables.subscriptions = [{ ...subscription("u1", "canceled"), current_period_end: new Date(NOW.getTime() - 864e5).toISOString() }];
    const stillPro = await call("tok-a");
    expect(stillPro.status).toBe(200);
    // A cancelled reader keeping Pro is the direction that costs the owner money, so the cached Pro standing here is
    // asserted rather than assumed.
    expect(stillPro.viewer).toBe("pro");
    const { invalidateFeedPrepool } = await import("@/lib/jobs/feedPrepoolCache");
    await invalidateFeedPrepool("u1");
    state.tableReads = [];
    const after = await call("tok-a");
    expect(after.status).toBe(200);
    expect(after.viewer).toBe("free");
    expect(prepoolReads()).toContain("subscriptions");
  }, 30000);

  // The keeper's cell (23 Dec): the feed path is EXPECTED to touch the prepool cache, and this names the keys it
  // writes. A harness that only ever asserts "no redis calls" cannot tell a new cache from a regression; this one says
  // which cache it expects to see, so the next cache added costs a line here rather than a red suite.
  it("the feed path writes exactly the two prepool keys, and no others in this namespace", async () => {
    await call("tok-a");
    expect(keysIn(state.redisCalls, PREPOOL_NAMESPACE).sort()).toEqual([
      "cm:prepool:ent:v1:u1",
      "cm:prepool:profile:v1:u1",
    ]);
  }, 30000);

  // The marks the live check needed and did not have (23 Dec). Four signed-in reads showed the prepool cache inert, and
  // nothing in the response could say whether that was a miss, a no-op adapter, or a write that never landed. These
  // cells pin the three answers separately, because from outside they look identical.
  it("marks the lookup miss on the first request and hit on the second", async () => {
    const first = await call("tok-a");
    expect(first.status).toBe(200);
    expect(first.timing).toMatch(/prepoolcache;dur=\d+;desc="miss"/);
    const second = await call("tok-a");
    expect(second.status).toBe(200);
    expect(second.timing).toMatch(/prepoolcache;dur=\d+;desc="hit"/);
  }, 30000);

  it("names the adapter the factory returned, and writes nothing to a no-op one", async () => {
    const enabled = await call("tok-a");
    expect(enabled.timing).toContain('prepoolstore;desc="upstash"');
    state.redisEnabled = false;
    state.redis.clear();
    state.redisCalls = [];
    state.tableReads = [];
    const disabled = await call("tok-a");
    // Fail-open: no Redis is a slower feed, never a failed one.
    expect(disabled.status).toBe(200);
    expect(disabled.timing).toContain('prepoolstore;desc="noop"');
    expect(disabled.timing).toMatch(/prepoolcache;dur=\d+;desc="miss"/);
    expect(prepoolReads().length).toBeGreaterThan(0);
    expect(keysIn(state.redisCalls, PREPOOL_NAMESPACE)).toEqual([]);
  }, 30000);

  it("has stored both entries by the time the response is returned", async () => {
    const res = await call("tok-a");
    expect(res.status).toBe(200);
    // Awaited, not fired and forgotten. An unawaited write can be terminated when the response ends, which is exactly
    // how a correct cache reads as a permanent miss. Asserted on the store rather than on the call list, so a write
    // that is issued and never lands fails here.
    expect([...state.redis.keys()].filter((k) => k.startsWith("cm:prepool:")).sort()).toEqual([
      "cm:prepool:ent:v1:u1",
      "cm:prepool:profile:v1:u1",
    ]);
  }, 30000);

  // The overlap (23 Dec). The check is a Supabase RPC, so awaited first it added its whole round trip to the critical
  // path - five guest shapes where serialized equalled db plus ratelimit exactly. These cells pin the three things that
  // must not change: it starts before the first read, it runs once, and a refused caller is still refused.
  it("starts the rate-limit check before the first table read, not after it", async () => {
    process.env.__CAREERMONKE_LEGACY_RATE_LIMIT = "false";
    try {
      const res = await call("tok-a");
      expect(res.status).toBe(200);
      expect(state.rpcCalls).toBe(1);
      // The check had already been issued when the first read ran, and it was still in flight while that read was
      // issued: that is the overlap, stated as an order rather than as a duration a slow machine could make flaky.
      // On the serial version this is false - the handler could not reach a read until the check had answered.
      expect(state.rpcBeforeFirstTableRead).toBe(1);
      expect(state.tableReadWhileRpcPending).toBe(true);
    } finally {
      process.env.__CAREERMONKE_LEGACY_RATE_LIMIT = "true";
    }
  }, 30000);

  it("still refuses a limited caller, with the same answer", async () => {
    process.env.__CAREERMONKE_LEGACY_RATE_LIMIT = "false";
    state.rateAllowed = false;
    try {
      const res = await call("tok-a");
      expect(res.status).toBe(429);
      expect(res.body.retryAfter).toBe(7);
      expect(res.timing).toMatch(/ratelimit;dur=\d+/);
    } finally {
      process.env.__CAREERMONKE_LEGACY_RATE_LIMIT = "true";
    }
  }, 30000);
});
