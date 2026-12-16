// Row 27: the single-id read can answer definitively, and the answer must not leak a paid field to a guest.
// Two things are pinned here: the marker that lets the client stop early, and the masking on the path that now
// reads the base jobs table under the service key (inactive rows included).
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
        // The single-id read is a batch read with one id now (ids=), so the route asks with `in`, not `eq`.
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

const LIVE_ID = "33333333-3333-4333-8333-333333333333";
const GONE_ID = "44444444-4444-4444-8444-444444444444";
const BASE = {
  id: LIVE_ID, title: "Senior Engineer", company: "Acme Corp", location: "Bengaluru, India",
  category: "engineering", remote: false, remote_scope: null, remote_eligibility: null, country_code: "IN",
  job_type: "full-time", verified: true, posted_at: new Date().toISOString(),
  created_at: new Date().toISOString(), first_seen_at: new Date().toISOString(),
  salary_min: 120000, salary_max: 150000, currency: "INR", salary_period: "year", salary_text: "INR 12L",
  top_keywords: ["TypeScript"], company_id: "co_1", status: "active", is_active: true,
  description: "PAID DESCRIPTION", skills: ["SQL"], apply_url: "https://acme.invalid/apply",
  companies: { name: "Acme Corp", logo_url: null },
};
const EXPIRED = { ...BASE, id: GONE_ID, status: "expired", is_active: false };

const req = (url: string, token?: string) => new Request(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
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
  state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
  state.tables = { jobs: [{ ...BASE }, { ...EXPIRED }], jobs_public: [], subscriptions: [] };
});

describe("single-id not-found marker", () => {
  it("an id that exists nowhere answers with the definitive marker", async () => {
    const res = await search(req("http://localhost/api/jobs/search?id=55555555-5555-4555-8555-555555555555", "tok-free"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.jobs).toEqual([]);
    expect(json.jobLookup).toBe("not-found");
  });

  it("an inactive job is still served, so the marker never means expired", async () => {
    const json = await (await search(req(`http://localhost/api/jobs/search?id=${GONE_ID}`, "tok-free"))).json();
    expect(json.jobs).toHaveLength(1);
    expect(json.jobs[0].id).toBe(GONE_ID);
    expect(json.jobLookup ?? null).toBeNull();
  });

  it("with the lock flag on, a Free reader gets no place and no salary on that inactive row", async () => {
    process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
    try {
      const json = await (await search(req(`http://localhost/api/jobs/search?id=${GONE_ID}`, "tok-free"))).json();
      expect(json.jobs[0].location).toBe("");
      expect(json.jobs[0].salary ?? "").toBe("");
      expect(json.jobs[0].comp_masked).toBe(true);
      expect(JSON.stringify(json)).not.toContain("Bengaluru");
      expect(JSON.stringify(json)).not.toContain("PAID DESCRIPTION");
    } finally {
      delete process.env.LOCK_LOCATION_SALARY_ENABLED;
    }
  });

  it("with the flag off the payload is unchanged, which is the owner's byte-identical rule", async () => {
    const json = await (await search(req(`http://localhost/api/jobs/search?id=${GONE_ID}`, "tok-free"))).json();
    expect(json.jobs[0].location).toBe("Bengaluru, India");
    expect(json.jobs[0].comp_masked ?? null).toBeNull();
  });
});
