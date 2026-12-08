import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const store = new Map<string, string>();
let dbCalls = 0;
vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => ({ get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => { store.set(k, v); return true; }, del: async () => true, incr: async () => 1, isEnabled: () => true }),
}));
vi.mock("@/lib/api/retainedJobsToday", () => ({
  countRetainedJobsToday: async () => { dbCalls++; return { ok: true, count: 7, asOf: "2026-12-08T00:00:00.000Z" }; },
}));
vi.mock("@/lib/api/newTodayFirstSeen", () => ({ newTodayField: async () => ({}) }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async (t: string) => (t === "good" ? { data: { user: { id: "u1" } }, error: null } : { data: { user: null }, error: new Error("bad") }) },
    from: () => { const b: any = { select: () => b, or: () => b, eq: () => b, then: (r: any) => r({ count: 11, error: null }) }; return b; },
  }),
}));

import { GET } from "../route";

const AUTH_BODY = { activeJobs: 99, companies: 5, jobsToday: 3, totalJobs: 99, companiesScanned: 5, updatedAt: "x" };
const ANON_BODY = { jobsToday: 3, updatedAt: "x" };
const seed = (kind: string, body: object) => store.set(`cc:v1:stats:${kind}:sv-1`, JSON.stringify({ storedAt: Date.now(), body }));

describe("GET /api/stats shared cache, route level", () => {
  const env = process.env;
  beforeEach(() => {
    store.clear(); dbCalls = 0;
    process.env = { ...env, NEXT_PUBLIC_SUPABASE_URL: "https://m.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k", STATS_SHARED_CACHE_ENABLED: "true", PUBLIC_EDGE_CACHE_DISABLED: "true" };
  });
  afterEach(() => { process.env = env; });

  it("a verified token gets the cached aggregate body with no database call", async () => {
    seed("auth", AUTH_BODY);
    const res = await GET(new Request("https://careermonke.com/api/stats", { headers: { authorization: "Bearer good" } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(AUTH_BODY);
    expect(res.headers.get("x-cm-shared-cache")).toBe("hit");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(dbCalls).toBe(0);
  });

  it("an unverified token never receives the auth entry", async () => {
    seed("auth", AUTH_BODY);
    const res = await GET(new Request("https://careermonke.com/api/stats", { headers: { authorization: "Bearer nope" } }));
    const body = await res.json();
    expect(body.activeJobs).toBeUndefined();
    expect(body.totalJobs).toBeUndefined();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("no Authorization header never receives the auth entry, only the anonymous one", async () => {
    seed("auth", AUTH_BODY);
    const res = await GET(new Request("https://careermonke.com/api/stats"));
    const body = await res.json();
    expect(body.activeJobs).toBeUndefined();
    seed("anon", ANON_BODY);
    const hit = await GET(new Request("https://careermonke.com/api/stats"));
    expect(await hit.json()).toEqual(ANON_BODY);
    expect(hit.headers.get("x-cm-shared-cache")).toBe("hit");
  });

  it("flag OFF: the cached entry is ignored", async () => {
    process.env.STATS_SHARED_CACHE_ENABLED = "false";
    seed("auth", AUTH_BODY);
    const res = await GET(new Request("https://careermonke.com/api/stats", { headers: { authorization: "Bearer good" } }));
    expect(res.headers.get("x-cm-shared-cache")).toBeNull();
    expect(dbCalls).toBe(1);
  });
});
