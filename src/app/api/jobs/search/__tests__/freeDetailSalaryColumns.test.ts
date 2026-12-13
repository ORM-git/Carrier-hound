import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Row 9: signed-in Free sees salary on the single-job detail. The unmasking is only real if the
// non-Pro service-key detail query actually selects the salary columns, so this spies the select list
// the real handler sends for ?id= and also checks the response for Free, guest and Pro.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  selects: [] as Array<{ table: string; cols: string }>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => (state.selects.push({ table, cols: String(cols) }), b);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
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

const ID = "22222222-2222-4222-8222-222222222222";
const JOB = {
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
  state.tables = {
    jobs: [{ ...JOB }],
    jobs_public: [{ ...JOB, company: "Verified Employer" }],
    subscriptions: [{
      user_id: "u_pro", status: "active", plan_id: "monthly",
      current_period_end: new Date(Date.now() + 10 * 864e5).toISOString(), grace_period_end: null,
      created_at: new Date().toISOString(),
    }],
  };
});

const detail = async (token?: string) => {
  const j = await (await search(req(`http://localhost/api/jobs/search?id=${ID}`, token))).json();
  return j.jobs?.[0];
};

describe("detail salary for signed-in Free", () => {
  it("Free detail query selects the salary columns and the response carries the salary", async () => {
    const d = await detail("tok-free");
    expect(d.id).toBe(ID);
    const single = state.selects.filter((s) => s.cols.includes("status, is_active") && !s.cols.startsWith("*"));
    expect(single.length).toBeGreaterThan(0);
    for (const s of single) {
      for (const col of ["salary_min", "salary_max", "currency", "salary_period"]) expect(s.cols).toContain(col);
    }
    expect(d.salary).toMatch(/120/);
    expect(d.company).not.toBe("Acme Corp"); // other paid fields stay masked
  });

  it("an unauthenticated detail request is refused, not masked", async () => {
    // Owner, 13 Dec 15:04 ("login jaroori he"): this route requires a session, so the old "guest sees a masked
    // row" contract is gone - a guest gets no row at all. The masking rules are still covered by the Free case below.
    const res = await search(new Request(`http://localhost/api/jobs/search?id=${ID}`));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe("AUTH_REQUIRED");
    expect(body.jobs).toEqual([]);
  });

  it("Pro detail control still carries the salary", async () => {
    const d = await detail("tok-pro");
    expect(d.salary).toMatch(/120/);
  });
});
