// /api/stats: a failed anonymous count serves the last value the route actually computed, with its own as-of
// time, instead of a 503. A 503 writes nothing to the cache, so the next poll pays the same count again.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const cache = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  writes: [] as Array<{ name: string; ttl?: number }>,
}));
vi.mock("@/lib/cache/publicEdgeCache", () => ({
  readPublicPayload: async (_url: string, name: string) => (cache.store.has(name) ? cache.store.get(name) : null),
  writePublicPayload: async (_url: string, name: string, payload: unknown, ttl?: number) => {
    cache.store.set(name, payload);
    cache.writes.push({ name, ttl });
  },
  publicEdgeCacheEnabledNow: async () => true,
}));

const countState = vi.hoisted(() => ({ ok: true, count: 1234 as number | null }));
vi.mock("@/lib/api/retainedJobsToday", () => ({
  RETAINED_COUNT_DEADLINE_MS: 4000,
  countRetainedJobsToday: async () => ({
    count: countState.ok ? countState.count : null,
    asOf: "2026-12-10T14:00:00.000Z",
    ok: countState.ok,
  }),
}));

import { GET } from "../route";

const originalEnv = process.env;
const LAST_GOOD = "stats:public:last-good";
const FRESH = "stats:public:v1";
const get = () => GET(new Request("https://careermonke.com/api/stats"));

beforeEach(() => {
  cache.store.clear();
  cache.writes = [];
  countState.ok = true;
  countState.count = 1234;
  process.env = {
    ...originalEnv,
    NEXT_PUBLIC_SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "mock-service-role-key",
  };
});
afterEach(() => {
  process.env = originalEnv;
});

describe("/api/stats last known good", () => {
  it("a failed count answers with the last value it computed, marked as such, not a 503", async () => {
    cache.store.set(LAST_GOOD, { jobsToday: 900, updatedAt: "2026-12-10T13:50:00.000Z" });
    countState.ok = false;
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-stats")).toBe("last-known-good");
    expect(res.headers.get("cache-control")).toContain("s-maxage");
    const body = await res.json();
    // The value and its own as-of time, so a reader can see it is not a fresh count.
    expect(body.jobsToday).toBe(900);
    expect(body.updatedAt).toBe("2026-12-10T13:50:00.000Z");
  });

  it("with no last known good value a failed count is still a 503, never a made-up number", async () => {
    countState.ok = false;
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Service unavailable" });
  });

  it("a successful count writes the fresh payload and keeps it as the last known good for longer", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).jobsToday).toBe(1234);
    const fresh = cache.writes.find((w) => w.name === FRESH);
    const lastGood = cache.writes.find((w) => w.name === LAST_GOOD);
    expect(fresh?.ttl).toBe(300);
    expect(lastGood?.ttl).toBe(6 * 60 * 60);
    expect(lastGood?.ttl).toBeGreaterThan(fresh!.ttl!);
  });
});
