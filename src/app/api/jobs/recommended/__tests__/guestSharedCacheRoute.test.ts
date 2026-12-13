import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Load win (d) at route level: the real /api/jobs/recommended handler with a fake DB and an in-memory Redis.
const s = vi.hoisted(() => ({ froms: 0, store: new Map<string, string>(), gets: 0, sets: 0, fail: false }));
const ROWS = [
  { id: "a1", title: "Frontend Engineer", location: "Remote", category: "software", remote: true, remote_scope: "worldwide", country_code: "US",
    job_type: "full-time", verified: true, posted_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", first_seen_at: "2026-01-01T00:00:00Z" },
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

let rec: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true" });
  rec = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);
beforeEach(() => { Object.assign(s, { froms: 0, gets: 0, sets: 0, fail: false }); s.store.clear(); });
afterEach(() => { delete process.env.RECOMMENDED_GUEST_SHARED_CACHE_ENABLED; delete process.env.RANKING_POOL_VERSION; });
const on = () => Object.assign(process.env, { RECOMMENDED_GUEST_SHARED_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1" });
// pageSize 1: the fake DB answers exactly one row, so the page is FULL. A short page is no longer stored (see the last
// test), and these three cases are about the cache's read/write rules, not about page length.
const URL_ = "https://x.test/api/jobs/recommended?pageSize=1";
const get = async (headers: Record<string, string> = {}) => { const r = await rec(new Request(URL_, { headers })); return { r, body: await r.text() }; };

describe("recommended guest shared cache (route level)", () => {
  it("OFF: never touches the shared cache", async () => {
    const a = await get();
    expect(a.r.status).toBe(200);
    expect(s.sets).toBe(0);
  });
  it("ON: guest hit serves the same bytes with no database call", async () => {
    on();
    const miss = await get();
    expect(miss.r.status).toBe(200);
    expect(s.sets).toBeGreaterThan(0);
    const froms = s.froms;
    const hit = await get();
    expect(hit.r.headers.get("x-cm-shared-cache")).toBe("hit");
    expect(hit.body).toBe(miss.body);
    expect(s.froms).toBe(froms);
    expect(JSON.parse(hit.body)).toMatchObject({ isPro: false });
  });
  it("ON: a hit carries the same x-cm-* headers as the fresh answer it cached", async () => {
    // The invariant a hit has to keep: it answers like the response it cached. Before this, a hit was rebuilt
    // from the body plus two headers, so a cached body reported no relaxation and no degradation while the body
    // itself said otherwise, and the request id was gone.
    on();
    const miss = await get();
    const hit = await get();
    const names = (r: Response) => Array.from(r.headers.keys())
      .map((k) => k.toLowerCase())
      .filter((k) => k.startsWith("x-cm-") && !["x-cm-shared-cache", "x-cm-request-id", "x-cm-cache-origin-request-id"].includes(k))
      .sort();

    expect(names(hit.r)).toEqual(names(miss.r));
    for (const k of names(miss.r)) expect(hit.r.headers.get(k)).toBe(miss.r.headers.get(k));
    // Always present, and "none" when nothing relaxed, so absence never means two things.
    expect(miss.r.headers.get("x-cm-relaxed")).toBe("none");
    expect(hit.r.headers.get("x-cm-relaxed")).toBe("none");
    // The hit answers with its own id and keeps the id of the compute that produced the body.
    expect(hit.r.headers.get("x-cm-cache-origin-request-id")).toBe(miss.r.headers.get("x-cm-request-id"));
    expect(hit.r.headers.get("x-cm-request-id")).toBeTruthy();
  });
  it("ON: a short page is not stored, so a guest is never handed a stored end-of-list", async () => {
    // Owner, 13 Dec: "list rukna nhi chyiye". A body that came back short can be a transient shortfall (a rung that
    // timed out), and storing it would serve that end-of-list to every guest for the entry's whole life. // would serve that end-of-list to every guest for the entry's whole life. The rule lives in isSharedSafeBody, so it
    on();
    const short = await rec(new Request("https://x.test/api/jobs/recommended?pageSize=25"));
    expect(short.status).toBe(200);
    expect(s.sets).toBe(0);
    expect(s.store.size).toBe(0);
  });
  it("ON: an Authorization request never reads or writes the shared cache", async () => {
    on();
    await get();
    const gets = s.gets, sets = s.sets;
    const signed = await get({ authorization: "Bearer some-token" });
    expect(signed.r.headers.get("x-cm-shared-cache")).toBeNull();
    expect([s.gets, s.sets]).toEqual([gets, sets]);
  });
});
