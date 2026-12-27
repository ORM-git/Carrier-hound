import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// posted_at order and puts verified rows first inside the window in app code. A normal search keeps today's ordering.
// (harness copied from listSelectCompaniesJoin.test.ts)
// Row 9 original note: signed-in Free sees salary on the single-job detail. The unmasking is only real if the
// non-Pro service-key detail query actually selects the salary columns, so this spies the select list
// the real handler sends for ?id= and also checks the response for Free, guest and Pro.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  selects: [] as Array<{ table: string; cols: string }>,
  queries: [] as Array<{ table: string; orders: string[]; limit: number | null; hasCursor: boolean }>,
  failVerifiedOrder: false,
  failAlways: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const q = { table, orders: [] as string[], limit: null as number | null, hasCursor: false };
    let recorded = false;
    const run = () => {
      if (table.startsWith("jobs") && !recorded) { recorded = true; state.queries.push(q); }
      if (table.startsWith("jobs") && (state.failAlways || (state.failVerifiedOrder && q.orders.includes("verified")))) {
        return { data: null, count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      }
      const data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => (state.selects.push({ table, cols: String(cols) }), b);
        if (prop === "order") return (c: string) => (q.orders.push(c), b);
        if (prop === "limit") return (n: number) => ((q.limit = n), b);
        if (prop === "or") return (f: string) => (/posted_at\.lt/.test(f) && (q.hasCursor = true), b);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        const user = state.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

// The diag line answers only to the signed-in owner (src/lib/admin/auth), so the round-trip tests below run as the
// owner and the anonymous case runs without it. Mocked rather than driven through a real session: this file is about
// what the route emits, not about admin auth, which has its own tests.
const admin = vi.hoisted(() => ({ isAdmin: false }));
vi.mock("@/lib/admin/auth", () => ({
  verifyAdminSession: async () => ({ isAdmin: admin.isAdmin, user: admin.isAdmin ? { id: "owner-1" } : null }),
}));

const ID = "22222222-2222-4222-8222-222222222222";
const mk = (n: number, verified: boolean) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, title: `Role ${n}`, company: "Acme", location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified,
  posted_at: new Date(Date.UTC(2026, 11, 8, 12, 0) - n * 3600e3).toISOString(), created_at: new Date().toISOString(),
  top_keywords: [], company_id: "co_1", status: "active", is_active: true,
});
const _JOB = {
  id: ID, title: "Senior Engineer", company: "Acme Corp", location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: true,
  posted_at: new Date().toISOString(), created_at: new Date().toISOString(),
  salary_min: 120000, salary_max: 150000, currency: "USD", salary_period: "year",
  top_keywords: ["TypeScript"], company_id: "co_1", status: "active", is_active: true,
  companies: { name: "Acme Corp", logo_url: null },
};

// Owner, 13 Dec 15:04 ("login jaroori he"): the feed requires a session, so a call that used to be a guest is
// now signed in as "tok-free" and asks for eligibility=off, so the set under test stays the one this file asserts.
const req = (url: string, token?: string) =>
  token
    ? new Request(url, { headers: { Authorization: `Bearer ${token}` } })
    : new Request(url + (url.includes("?") ? "&" : "?") + "eligibility=off", { headers: { Authorization: "Bearer tok-free" } });
let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.selects = [];
  state.users = {
    "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} },
    "tok-pro": { id: "u_pro", email: "pro@example.com", user_metadata: {} },
  };
  state.queries = [];
  state.failVerifiedOrder = false;
  state.failAlways = false;
  state.tables = {
    jobs: [mk(1, false), mk(2, true), mk(3, false), mk(4, true), mk(5, false)], subscriptions: [],
    jobs_public: [mk(1, false), mk(2, true), mk(3, false), mk(4, true), mk(5, false)],
  };
});

const get = (qs: string) => search(req(`http://localhost/api/jobs/search?${qs}`));
const titles = async (res: Response) => ((await res.json()).jobs as any[]).map((j) => j.title);

describe("?diag=1 header behaviour", () => {
  beforeEach(() => { admin.isAdmin = true; });
  // QA2 caught this by hand: the header threw on a non-Latin1 query, because a Response header must be Latin-1 and
  // JSON.stringify leaves those characters raw. The source pin in diagLogContract.test.ts only proves the code says
  // encodeURIComponent; this proves the route actually answers 200 and returns a header that decodes back. Same class
  // of hole as a passing suite over an inert change, so it is pinned behaviourally.
  const HINDI = "\u0907\u0902\u091c\u0940\u0928\u093f\u092f\u0930";

  it("answers 200 with a header that round-trips a non-Latin1 query", async () => {
    const res = await get(`q=${encodeURIComponent(HINDI)}&diag=1`);
    expect(res.status).toBe(200);
    const raw = res.headers.get("X-Jobs-Diag");
    expect(raw).toBeTruthy();
    const facts = JSON.parse(decodeURIComponent(raw as string));
    expect(facts.params.q).toBe(HINDI);
  });

  it("answers 200 for a Chinese query and an emoji query too", async () => {
    for (const q of ["\u5de5\u7a0b\u5e08", "\ud83d\ude80 engineer"]) {
      const res = await get(`q=${encodeURIComponent(q)}&diag=1`);
      expect(res.status).toBe(200);
      const facts = JSON.parse(decodeURIComponent(res.headers.get("X-Jobs-Diag") as string));
      expect(facts.params.q).toBe(q);
    }
  });

  it("sends no header without the param", async () => {
    const res = await get("q=engineer");
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Jobs-Diag")).toBeNull();
  });

  it("answers an anonymous ?diag=1 with the ordinary response: no header at all", async () => {
    admin.isAdmin = false;
    const res = await get("q=engineer&diag=1");
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Jobs-Diag")).toBeNull();
    // The ordinary response is still a real feed, not a refusal: the leak is closed without breaking the load.
    expect((await titles(res)).length).toBeGreaterThan(0);
  });
});
