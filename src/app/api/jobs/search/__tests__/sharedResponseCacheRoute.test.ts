import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Row 73 at route level: the real /api/jobs/search handler with a fake DB and an in-memory Redis.
const s = vi.hoisted(() => ({ froms: 0, store: new Map<string, string>(), gets: 0, sets: 0, fail: false }));
const ROWS = [
  { id: "a1", title: "Frontend Engineer", location: "Remote", category: "software", remote: true, remote_scope: "worldwide", country_code: "US",
    job_type: "full-time", verified: true, status: "active", is_active: true, source_type: "direct", posted_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", first_seen_at: "2026-01-01T00:00:00Z" },
];

vi.mock("@supabase/supabase-js", () => {
  function from(_t: string) {
    s.froms++;
    const b: any = new Proxy({}, {
      get(_x, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: ROWS, count: ROWS.length, error: null }).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = { auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) }, from,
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
beforeEach(() => { Object.assign(s, { froms: 0, gets: 0, sets: 0, fail: false }); s.store.clear(); });
afterEach(() => { delete process.env.SHARED_RESPONSE_CACHE_ENABLED; delete process.env.RANKING_POOL_VERSION; });
const on = () => Object.assign(process.env, { SHARED_RESPONSE_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1" });
// pageSize 1: one fake row is a full page, which is what the cache will store (a short page is never shared).
const URL_ = "https://x.test/api/jobs/search?category=software&page=1&pageSize=1";
const get = async (headers: Record<string, string> = {}) => { const r = await search(new Request(URL_, { headers })); return { r, body: await r.text() }; };

describe("row 73 route: shared response cache on /api/jobs/search", () => {
  it("OFF: never touches the cache; every request hits the DB", async () => {
    const a = await get(); const b = await get();
    expect(a.r.status).toBe(200);
    expect(b.body).toBe(a.body);
    expect(s.gets + s.sets).toBe(0);
    expect(s.froms).toBeGreaterThan(0);
  });
  it("OFF and ON produce byte-identical guest bodies; the ON hit skips the DB and serves the same bytes", async () => {
    const off = await get();
    on();
    const miss = await get();
    const fromsAfterMiss = s.froms;
    const hit = await get();
    expect(miss.body).toBe(off.body);
    expect(hit.body).toBe(off.body);
    expect(hit.r.headers.get("x-cm-shared-cache")).toBe("hit");
    expect(s.froms).toBe(fromsAfterMiss);
    expect(JSON.parse(hit.body)).toMatchObject({ isPro: false });
  });
  it("a request with Authorization never reads or writes the shared cache (Free/Pro never see a shared entry)", async () => {
    on();
    await get(); // guest fills the entry
    const gets = s.gets, sets = s.sets;
    const signed = await get({ authorization: "Bearer some-token" });
    expect(signed.r.headers.get("x-cm-shared-cache")).toBeNull();
    expect([s.gets, s.sets]).toEqual([gets, sets]);
  });
  it("cache failure: the normal path, same body, no error", async () => {
    const off = await get();
    on(); s.fail = true;
    const r = await get();
    expect(r.r.status).toBe(200);
    expect(r.body).toBe(off.body);
  });
});
