import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Row 73 at route level: the real /api/jobs/search handler with a fake DB and an in-memory Redis.
const s = vi.hoisted(() => ({ froms: 0, store: new Map<string, string>(), gets: 0, sets: 0, fail: false, pending: [] as Promise<unknown>[], withCtx: true }));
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
vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => (s.withCtx ? { env: undefined, ctx: { waitUntil: (p: Promise<unknown>) => { s.pending.push(p); } } } : { env: undefined }),
}));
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
beforeEach(() => { Object.assign(s, { froms: 0, gets: 0, sets: 0, fail: false, pending: [], withCtx: true }); s.store.clear(); });
afterEach(() => { vi.useRealTimers(); delete process.env.SHARED_RESPONSE_CACHE_ENABLED; delete process.env.RANKING_POOL_VERSION; });
const on = () => Object.assign(process.env, { SHARED_RESPONSE_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1" });
// pageSize 1: one fake row is a full page, which is what the cache will store (a short page is never shared).
const URL_ = "https://x.test/api/jobs/search?category=software&page=1&pageSize=1";
const get = async (headers: Record<string, string> = {}) => { const r = await search(new Request(URL_, { headers })); return { r, body: await r.text() }; };

describe("stale-while-revalidate on /api/jobs/search", () => {
  it("a page past 2 minutes is served at once as stale (no DB wait), and rebuilt in the background", async () => {
    on();
    const first = await get(); // miss, stores the entry
    expect(first.r.headers.get("x-cm-shared-cache")).toBeNull();
    const storedAtMs = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(storedAtMs + 200_000);
    const fromsBefore = s.froms;
    s.pending.length = 0; // earlier cache writes also run through waitUntil now; count only what this request schedules
    const stale = await get();
    expect(stale.r.headers.get("x-cm-shared-cache")).toBe("stale");
    expect(stale.body).toBe(first.body);
    expect(s.pending).toHaveLength(2); // the background refresh plus its own cache write
    await Promise.all(s.pending);
    expect(s.froms).toBeGreaterThan(fromsBefore); // the refresh read the DB
    const after = await get();
    expect(after.r.headers.get("x-cm-shared-cache")).toBe("hit"); // refreshed entry is fresh again
    expect(after.body).toBe(first.body);
  });
  it("past 10 minutes the entry is gone: a normal miss, nothing scheduled", async () => {
    on();
    await get();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 700_000);
    s.pending.length = 0;
    const r = await get();
    expect(r.r.headers.get("x-cm-shared-cache")).toBeNull();
    expect(s.pending).toHaveLength(1); // only this miss's own cache write, no background refresh
  });
  it("without a waitUntil there is no stale serving (nothing could refresh it)", async () => {
    on();
    await get();
    s.withCtx = false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 200_000);
    const r = await get();
    expect(r.r.headers.get("x-cm-shared-cache")).toBeNull();
  });
  it("a signed-in request never gets a stale shared page", async () => {
    on();
    await get();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 200_000);
    const r = await get({ authorization: "Bearer some-token" });
    expect(r.r.headers.get("x-cm-shared-cache")).toBeNull();
  });
});
