// The order of the feed and the number printed on each card must be the same score.
//
// Owner, 13 Dec: a clean category=engineering answer served 84.19, 50, 96.08, 83.93 - a card printing 50 above a
// card printing 96. The page is ordered by the relaxed ranker's raw score (recommendations.ts rankContinuation,
// matchScore = s.score) and printed with a second, stricter score (route.ts sharedDisplayScore = remap of
// scoreJobRecommendation over the display answers). Two functions over two different inputs: a row the relaxed
// ranker admits can sort high and print 50, because remapMatchScore(0) is 50.
//
// This asserts the property he actually asked for - the printed score never rises down the page - on a real
// category answer. It is red on the code before the fix and green after it. Mocked Supabase only.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, afterAll } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { __setFeedNoCountForTests } from "@/lib/jobs/feedNoCount";
import { isCompanyMarkRead } from "./jobsReadLabel";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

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
    let companyMark = false;
    const run = () => {
      if (table.startsWith("jobs")) state.jobQueries.push(companyMark ? "company-mark" : kind);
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
        if (prop === "select") return (cols: string) => ((companyMark = isCompanyMarkRead(cols)), b);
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
// Strict: frontend in India (with an unknown-requirements twin). Widened (9 Dec, reading B): sales in India at the
// role tier; the on-site US row never widens in (other countries is worldwide/open remote only).
const JOBS = [
  job("e1-frontend", "Frontend Developer", "IN"),
  job("e2-counsel", "Commercial Counsel", "IN", { category: "engineering", salary_text: null }),
  job("e3-sales", "Account Executive", "IN", { category: "engineering", salary_text: null }),
  job("e4-frontend", "Senior Frontend Developer", "IN"),
  job("e5-support", "Help Desk Engineer", "IN", { category: "engineering", salary_text: null }),
];
const FLAGS = ["TIER_CONTINUATION_ENABLED", "SHARED_RANKING_CACHE_ENABLED", "RANKING_POOL_VERSION"];

let GET: (r: Request) => Promise<Response>;
const call = async (qs = "pageSize=50") => (await GET(new Request(`http://localhost/api/jobs/recommended?${qs}`, { headers: { Authorization: "Bearer tok-free" } }))).json();

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  // A replay of recorded bodies, so FEED_NO_COUNT (on by default since #1627) is pinned off to keep them replayable.
  __setFeedNoCountForTests(false);
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const f of FLAGS) delete process.env[f];
  // The ladder ships on (owner 13 Dec). These replays are the recorded strict-pool bodies, so the ladder is
  // explicitly off here; 995.2-995.5 turn it on for the widening cases.
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.jobQueries = []; state.redis.clear(); state.redisCalls = []; state.delayFirstJobsMs = 0;
  state.tables = {
    jobs: JOBS, jobs_public: JOBS, subscriptions: [],
    user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }],
  };
});
afterEach(() => { vi.useRealTimers(); for (const f of FLAGS) delete process.env[f]; });

describe("the printed score is the order", () => {
  it("never rises down a clean category answer", async () => {
    const body = await call("category=engineering&pageSize=25");
    const printed = body.jobs.map((j: any) => j.matchScore);
    const rises = printed
      .map((s: any, i: number) => (i > 0 && s > printed[i - 1] ? `${i}: ${printed[i - 1]} -> ${s} (${body.jobs[i].id})` : null))
      .filter(Boolean);
    expect(rises).toEqual([]);
  });

  it("drops a zero-scoring row on a For You answer, where the profile gate decides admission", async () => {
    // Without an explicit category the profile gate decides what belongs in the list, so a row the display scorer
    // puts at raw 0 is not for this reader and must not appear. remapMatchScore(0) is 50, so a printed 50 on this
    // path means a zero survived.
    const body = await call("pageSize=25");
    const atFloor = body.jobs.filter((j: any) => j.matchScore === 50).map((j: any) => j.id);
    expect(atFloor).toEqual([]);
  });
});
