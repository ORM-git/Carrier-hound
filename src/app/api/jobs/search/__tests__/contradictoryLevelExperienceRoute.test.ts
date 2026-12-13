import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Contradictory Level + Experience at route level: the real /api/jobs/search handler with a fake DB and an in-memory Redis.
const s = vi.hoisted(() => ({ froms: 0, tables: [] as string[], store: new Map<string, string>(), gets: 0, sets: 0, fail: false }));
const ROWS = [
  { id: "a1", title: "Frontend Engineer", location: "Remote", category: "software", remote: true, remote_scope: "worldwide", country_code: "US",
    job_type: "full-time", verified: true, posted_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", first_seen_at: "2026-01-01T00:00:00Z" },
];

const AUTH = { Authorization: "Bearer tok-in" };

vi.mock("@supabase/supabase-js", () => {
  function from(_t: string) {
    s.froms++; s.tables.push(_t);
    const b: any = new Proxy({}, {
      get(_x, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: ROWS, count: ROWS.length, error: null }).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = { auth: { getUser: async (token: string) => (token ? { data: { user: { id: "u-in" } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) }, from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }) };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/cache/redis", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/redis")>()),
  getRedis: () => ({
    async get(k: string) { s.gets++; if (s.fail) throw new Error("down"); return s.store.get(k) ?? null; },
    async set(k: string, v: string) { s.sets++; if (s.fail) throw new Error("down"); s.store.set(k, v); return true; },
    async del() { return true; }, async incr() { return 1; }, isEnabled: () => true,
  }),
}));

let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true" });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);
beforeEach(() => { Object.assign(s, { froms: 0, gets: 0, sets: 0, fail: false }); s.tables = []; s.store.clear(); });
const get = async (qs: string) => { const r = await search(new Request(`https://x.test/api/jobs/search?${qs}`, { headers: AUTH })); return { r, j: await r.json() }; };

describe("level + experience that exclude each other", () => {
  it("level=senior with experience 3-5: empty page, 200, no database read", async () => {
    const { r, j } = await get("level=senior&experience=3-5&pageSize=10");
    expect(r.status).toBe(200);
    // A signed-in reader costs a few lookups of its own (preferences, subscription), so the invariant is
    // "no jobs read", not "no from() at all": the exclusion still short-circuits before the query.
    expect(s.tables.filter((t) => t.includes("job"))).toEqual([]);
    expect(j).toMatchObject({ jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null, page: 1, pageSize: 10, isPro: false });
  });
  it("a compatible pair still queries the database", async () => {
    const { r, j } = await get("level=senior&experience=5-8&pageSize=10");
    expect(r.status).toBe(200);
    expect(s.froms).toBeGreaterThan(0);
    expect(j.jobs.length).toBeGreaterThan(0);
  });
  it("level alone and experience alone still query the database", async () => {
    await get("level=senior&pageSize=10"); const a = s.froms; expect(a).toBeGreaterThan(0);
    await get("experience=3-5&pageSize=10"); expect(s.froms).toBeGreaterThan(a);
  });
});
