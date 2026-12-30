// The feed's profile reads are cached for the reader, not re-read on every request (30 Dec 2026).
//
// db_p50 on the feed went 202ms -> 503ms once the onboarding cookie stopped standing in for the profile: the cookie had
// been the cache, and the three reads below ran on every session-carrying request once it went. The recommended route
// already caches them; this route did not.
//
// What this file pins is the sequence that can cost money if it breaks, not the cache module (that has its own cells):
// a second request issues no entitlement read, and a downgrade is visible on the very next request because the
// invalidator clears the same key the route reads. A cell that called the invalidator and asserted its return value
// would prove nothing about the route.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (res: any, rej: any) =>
            Promise.resolve({ data: [{ id: "j1", title: "Support Engineer", company: "Acme", category: "customer-support", posted_at: new Date().toISOString(), verified: true, is_active: true, status: "active" }], count: 1, error: null }).then(res, rej);
        }
        if (prop === "select") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-pro" } }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

// An in-memory adapter behind the same interface the route gets, so the cache is exercised rather than stubbed.
const store = vi.hoisted(() => ({ map: new Map<string, string>(), gets: [] as string[], sets: [] as string[] }));
vi.mock("@/lib/cache/redis", () => {
  const adapter = {
    isEnabled: () => true,
    get: async (k: string) => {
      store.gets.push(k);
      return store.map.get(k) ?? null;
    },
    set: async (k: string, v: string) => {
      store.sets.push(k);
      store.map.set(k, v);
      return true;
    },
    del: async (k: string) => {
      store.map.delete(k);
      return true;
    },
    incr: async () => 1,
    runScript: async () => null,
  };
  return { getRedis: () => adapter };
});

// The entitlement read, counted: the whole point of the cache is how many times this runs.
const ent = vi.hoisted(() => ({ isPro: true, calls: 0 }));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => ({ isPro: ent.isPro }),
  getServerEntitlementOrNull: async () => {
    ent.calls += 1;
    return { isPro: ent.isPro };
  },
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let search: (r: Request) => Promise<Response>;
let invalidateFeedPrepool: (userId: string) => Promise<boolean>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
  invalidateFeedPrepool = (await import("@/lib/jobs/feedPrepoolCache")).invalidateFeedPrepool;
}, 60000);

beforeEach(() => {
  store.map.clear();
  store.gets.length = 0;
  store.sets.length = 0;
  ent.isPro = true;
  ent.calls = 0;
});

const call = async () => {
  const res = await search(new Request("https://x.test/api/jobs/search?pageSize=5", { headers: { Authorization: "Bearer tok" } }));
  return res.json();
};

describe("the feed's profile reads are cached for the reader", () => {
  it("a second request issues no entitlement read, and still serves the paid answer", async () => {
    const first = await call();
    expect(first.isPro).toBe(true);
    expect(ent.calls).toBe(1);
    const second = await call();
    expect(ent.calls, "the second request re-read the profile").toBe(1);
    expect(second.isPro).toBe(true);
    expect(store.sets.length).toBeGreaterThan(0);
  });

  it("a downgrade is visible on the very next request, because the invalidator clears the key the route reads", async () => {
    await call();
    expect(ent.calls).toBe(1);
    // The reader is downgraded, and the webhook path clears the cache as it does today.
    ent.isPro = false;
    await invalidateFeedPrepool("u-pro");
    const after = await call();
    expect(ent.calls, "the route served the cached Pro after the invalidation").toBe(2);
    expect(after.isPro).toBe(false);
  });
});
