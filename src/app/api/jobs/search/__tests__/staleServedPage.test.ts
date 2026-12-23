/**
 * A stored page served because the live read did not come back (24 Dec, option 3).
 *
 * The one mistake this design could make silently is serving a stored page with the STORING reader's per-user fields on
 * it. The stored entry carries none by construction (the cache refuses any body with a per-user key), and the served page
 * is produced by the ordinary tail, which computes every per-user field for whoever is reading. This pins the second
 * half: the same reader's healthy page and the stored page they are served must agree on the score, field for field,
 * with the live read hanging.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  redis: new Map<string, string>(),
  jobReads: 0,
  hangJobs: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    let limit: number | null = null;
    let write = false;
    const orders: Array<{ col: string; asc: boolean }> = [];
    const run = () => {
      if (write) return { data: [], error: null, count: 0 };
      let rows = (db.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      for (const o of [...orders].reverse()) rows = [...rows].sort((a, b) => (a[o.col] === b[o.col] ? 0 : (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1)));
      const count = rows.length;
      if (limit != null) rows = rows.slice(0, limit);
      return { data: rows.map((r) => structuredClone(r)), error: null, count };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") {
          // The stalled live read: the scan's query never settles, which is the state the stored page exists for.
          if (db.hangJobs && (table === "jobs" || table === "jobs_public")) return (_res: any) => new Promise(() => {});
          return (res: any, rej: any) => Promise.resolve().then(run).then(res, rej);
        }
        if (p === "maybeSingle" || p === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        if (p === "select") return () => b;
        if (p === "insert" || p === "update" || p === "upsert" || p === "delete") return () => { write = true; return b; };
        if (p === "eq") return (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; };
        if (p === "in") return (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return b; };
        if (p === "or") return (e: string) => { preds.push((r) => matchesPostgrestOr(e, r)); return b; };
        if (p === "order") return (col: string, o?: { ascending?: boolean }) => { orders.push({ col, asc: o?.ascending !== false }); return b; };
        if (p === "limit") return (n: number) => { limit = n; return b; };
        return () => b;
      },
    });
    return b;
  }
  const client = {
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
    auth: {
      getUser: async (token?: string) => {
        const user = db.users[token || ""];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));
vi.mock("@/lib/cache/redis", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/redis")>()),
  getRedis: () => ({
    get: async (k: string) => db.redis.get(k) ?? null,
    set: async (k: string, v: string) => { db.redis.set(k, v); return "OK"; },
    del: async (k: string) => { db.redis.delete(k); return 1; },
    incr: async () => 1,
    expire: async () => 1,
  }),
}));

const TOKEN = "tok-pro";
const URL_ = "https://x.test/api/jobs/search?q=engineer&pageSize=5";
const job = (i: number) => ({
  id: `job-${i}`, title: `Engineer ${i}`, company: `Co ${i}`, company_id: `co-${i}`,
  location: "Remote", remote: true, is_active: true, status: "active", verified: true,
  source_type: "greenhouse", category: "engineering", posted_at: new Date(Date.now() - i * 3600e3).toISOString(),
  created_at: new Date(Date.now() - i * 3600e3).toISOString(), first_seen_at: new Date(Date.now() - i * 3600e3).toISOString(),
  salary_min: 100000, salary_max: 150000, salary_currency: "USD",
});

let GET: (r: Request) => Promise<Response>;
beforeEach(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    SIGNED_IN_SHARED_CACHE_ENABLED: "true",
    RANKING_POOL_VERSION: "v-test-1",
  });
  db.tables = { jobs: Array.from({ length: 5 }, (_, i) => job(i + 1)), user_preferences: [] as any[], job_descriptions: [] as any[] };
  db.users = { [TOKEN]: { id: "pro-1", email: "pro@example.invalid", user_metadata: {} } };
  db.redis.clear();
  db.jobReads = 0;
  db.hangJobs = false;
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

afterEach(() => {
  db.hangJobs = false;
});

const call = () => GET(new Request(URL_, { headers: { Authorization: `Bearer ${TOKEN}` } }));

describe("a page served from the store because the live read stalled", () => {
  it("carries the reading reader's own per-user fields, not a copy of anyone else's", async () => {
    // 1. A healthy read fills the store and gives us this reader's own per-user fields to compare against.
    const healthy = await call();
    expect(healthy.status).toBe(200);
    const healthyBody = await healthy.json();
    expect(healthyBody.jobs.length).toBeGreaterThan(0);
    const stored = Array.from(db.redis.entries()).filter(([k]) => k.includes("sv-search-rows-v1"));
    expect(stored.length).toBe(1);
    // The stored entry itself carries no per-user field: that is what makes a stored page safe to hand to anyone.
    expect(stored[0][1]).not.toContain("matchScore");

    // 2. Age the entry past the fresh window and into the stale one, then stall the live read.
    const [key, raw] = stored[0];
    const value = JSON.parse(raw);
    value.storedAt = Date.now() - 5 * 60 * 1000;
    db.redis.set(key, JSON.stringify(value));
    db.hangJobs = true;

    // 3. The answer is the stored page, marked, and every per-user field on it is computed for this reader.
    const served = await call();
    expect(served.status).toBe(200);
    expect(served.headers.get("x-cm-partial")).toBe("stale");
    const body = await served.json();
    expect(body.partial).toBe(true);
    expect(body.partialReason).toBe("stale");
    expect(body.jobs.length).toBe(healthyBody.jobs.length);
    expect(body.jobs.map((j: any) => j.id)).toEqual(healthyBody.jobs.map((j: any) => j.id));
    for (let i = 0; i < body.jobs.length; i++) {
      expect(body.jobs[i].matchScore).toEqual(healthyBody.jobs[i].matchScore);
      expect(body.jobs[i].comp_masked ?? null).toEqual(healthyBody.jobs[i].comp_masked ?? null);
      expect(body.jobs[i].salary ?? null).toEqual(healthyBody.jobs[i].salary ?? null);
    }
  }, 30000);
});
