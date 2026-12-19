// A signed-in answer from the search route is about one reader, so no shared cache may keep it.
//
// Measured on the live build de876832d02d: GET /api/jobs/search answered with no Cache-Control header at all, guest or
// otherwise (only cf-cache-status: DYNAMIC). The handler pins a directive only on its session-rotation branch, so an
// ordinary authenticated page - real company names, salaries and apply links for a Pro reader, a score derived from
// that reader's own resume, filters from their saved preferences - arrived with nothing stopping a shared cache from
// keeping it and handing it to the next reader. /api/jobs/recommended already answers this way for the same reason.
//
// The guest answer is not the same thing: masked rows, no reader. docs/cache-posture.md records the split as
// anonymous-safe vs authenticated/private and forbids an unconditional public s-maxage on this route, so the second
// test pins the guest answer as untouched rather than newly uncacheable.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) =>
        filters.every(([c, v]) => (Array.isArray(v) ? v.includes(r[c]) : r[c] === v)));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => Promise.resolve(run()).then(res);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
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

const LIVE = "33333333-3333-4333-8333-333333333333";
const BASE = {
  id: LIVE, title: "Senior Engineer", company: "Acme Corp", location: "Bengaluru, India", category: "engineering",
  remote: false, remote_scope: null, remote_eligibility: null, country_code: "IN", country: "India",
  job_type: "full-time", verified: true, posted_at: "2026-12-01T00:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z",
  first_seen_at: "2026-12-01T00:00:00.000Z", salary_min: 120000, salary_max: 150000, currency: "INR",
  salary_period: "year", salary_text: "INR 12L", top_keywords: [], company_id: "co_1", status: "active",
  is_active: true, description: "", skills: [], apply_url: "https://acme.invalid/apply",
  companies: { name: "Acme Corp", logo_url: null, domain: "acme.invalid" },
};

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
  state.users = {
    "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} },
    "tok-pro": { id: "u_pro", email: "pro@example.com", user_metadata: { plan: "pro" } },
  };
  state.tables = { jobs: [{ ...BASE }], jobs_public: [], subscriptions: [] };
});

const authed = (path: string, token = "tok-pro") =>
  new Request(`http://localhost${path}`, { headers: { Authorization: `Bearer ${token}` } });

describe("the signed-in search answer is never shared between readers", () => {
  it("marks a signed-in answer private and unstorable", async () => {
    const res = await search(authed(`/api/jobs/search?id=${LIVE}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("marks a signed-in refusal the same way, so an error cannot be cached either", async () => {
    const tooMany = Array.from({ length: 61 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`).join(",");
    const res = await search(authed(`/api/jobs/search?ids=${tooMany}`));
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("leaves the guest answer's caching to the route, as the documented split requires", async () => {
    const res = await search(new Request(`http://localhost/api/jobs/search?id=${LIVE}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBeNull();
  });
});

// Main, 19 Dec: the guest answer is cacheable on purpose, but it is not the same answer as a signed-in one, and a
// cache that keeps it by URL alone will hand it to the next request to that URL whatever Authorization it carries.
// Measured live: guest 200 with no cache-control and no Vary, bearer 200 with private, no-store.
describe("no cache may answer a bearer request with the guest body", () => {
  it("the guest answer varies on Authorization, so a stored copy is not a hit for a bearer request", async () => {
    const res = await search(new Request(`http://localhost/api/jobs/search?id=${LIVE}`));
    expect(res.status).toBe(200);
    // The guest shape is still cacheable - the directive is untouched.
    expect(res.headers.get("cache-control")).toBeNull();
    expect(res.headers.get("vary")?.toLowerCase()).toContain("authorization");
  });

  it("the signed-in answer varies on it too, and stays unstorable", async () => {
    const res = await search(authed(`/api/jobs/search?id=${LIVE}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("vary")?.toLowerCase()).toContain("authorization");
  });

  it("an existing Vary is kept and Authorization added to it, not replaced", async () => {
    const res = await search(authed(`/api/jobs/search?id=${LIVE}`));
    const vary = (res.headers.get("vary") || "").toLowerCase();
    expect(vary.split(",").map((v) => v.trim())).toContain("authorization");
  });
});
