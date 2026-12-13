// The deadline fallback answers a Pro reader as a Free one: isPro: false, personalized: false, no salary, no
// scores. This asserts the part that is a lie rather than a degradation - the claim about the reader's own account -
// and leaves the parts that genuinely cannot be computed as unknown.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { decodeSnapshot, UNDECIDED_POLICY, CONTRACT_VERSION as SNAPSHOT_CONTRACT } from "@/lib/checklist/rankedSnapshotLifecycle";
import { __setFeedNoCountForTests } from "@/lib/jobs/feedNoCount";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>, jobQueries: [] as string[], redis: new Map<string, string>(), redisCalls: [] as string[],
  /** Real-millisecond delay applied to the FIRST jobs query only, so a pool can be made to miss its budget. */
  delayFirstJobsMs: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let kind = "pool";
    const run = () => {
      if (table.startsWith("jobs")) state.jobQueries.push(kind);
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
        if (prop === "then") {
        const delay = table.startsWith("jobs") && state.delayFirstJobsMs > 0 ? state.delayFirstJobsMs : 0;
        if (delay) state.delayFirstJobsMs = 0; // one slow query, then the stack behaves
        return (res: any, rej: any) =>
          (delay ? new Promise((r) => setTimeout(r, delay)) : Promise.resolve()).then(() => run()).then(res, rej);
      }
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => ((kind = c === "id" ? "by-id" : kind), preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => (t === "tok-free" ? { data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => ({
    get: async (k: string) => (state.redisCalls.push(`get ${k}`), state.redis.get(k) ?? null),
    set: async (k: string, v: string) => (state.redisCalls.push(`set ${k}`), state.redis.set(k, v), true),
    del: async () => true, incr: async () => null, isEnabled: () => true,
  }),
}));


const NOW = new Date("2026-12-01T09:00:00.000Z");
const job = (id: string, title: string, country: string, o: Record<string, unknown> = {}) => ({
  id, title, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  location: country === "IN" ? "Bengaluru, India" : "Austin, TX", country_code: country, country, salary_min: 100000, salary_max: 120000, currency: "USD",
  salary_period: "year", salary_text: "$100k - $120k", source_type: "direct", source: "direct", status: "active", is_active: true,
  posted_at: new Date(NOW.getTime() - 2 * 864e5).toISOString(), created_at: new Date(NOW.getTime() - 2 * 864e5).toISOString(), ...o,
});
const JOBS = [job("d1", "Backend Engineer", "IN"), job("d2", "Backend Developer", "IN"), job("d3", "Software Engineer", "IN")];

let GET: (r: Request) => Promise<Response>;
const call = async (qs = "pageSize=25") => (await GET(new Request(`http://localhost/api/jobs/recommended?${qs}`, { headers: { Authorization: "Bearer tok-free" } }))).json();

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  __setFeedNoCountForTests(false);
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.jobQueries = []; state.redis.clear(); state.redisCalls = []; state.delayFirstJobsMs = 0;
  state.tables = {
    jobs: JOBS, jobs_public: JOBS,
    subscriptions: [{ user_id: "u1", plan_id: "pro_comp", status: "active", currency: "INR", amount: 0,
      current_period_start: "2026-12-01T00:00:00.000Z", current_period_end: "2027-12-01T00:00:00.000Z", cancel_at_period_end: false, provider: "manual" }],
    user_preferences: [{ user_id: "u1", roles: ["Backend Engineer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }],
  };
});
afterEach(() => { vi.useRealTimers(); delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS; });

describe("the deadline fallback keeps who is calling", () => {
  it("a Pro session that trips the deadline is not told it is not Pro", async () => {
    // The route's own ceiling, at its floor so the test is quick; the first jobs read then outlives it.
    process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "500";
    state.delayFirstJobsMs = 900;
    const body = await call();
    expect(body.degraded).toBe("deadline-fallback");
    // The claim: never a false statement about the reader's own account.
    expect(body.isPro).not.toBe(false);
    expect(body.isPro).toBe(true);
    // Scoring genuinely cannot be computed without the pool, so it stays unknown rather than invented.
    expect(body.personalized).toBeNull();
    for (const j of body.jobs) expect(j.matchScore).toBeNull();
  }, 20000);
});
