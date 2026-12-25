import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PRO_JOB_COLUMNS, PRO_SELECT, proSelectFor } from "@/lib/jobs/proSearchSelect";

/**
 * A read through a RELATION FUNCTION must not ask for the companies embed (25 Dec 2026).
 *
 * An industry filter or a pill replaces the relation with `jobs_matching_industry_filter` /
 * `jobs_matching_job_function_filter`, both `RETURNS SETOF public.jobs`. A function has no embedded relationship, so
 * `companies(...)` on that relation answers a PostgREST embed error and the route's ladder re-runs the whole query
 * without it (`isEmbedUnsupported`, route.ts:1971). Every Pro search with an industry filter or a pill therefore paid
 * one failed round trip before the real one - a wasted query on the two filters that are already the most expensive.
 *
 * The first cell is the route's actual request; the last two pin the selector so the 42703 fallback keeps its meaning
 * on both paths.
 */
const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  tableSelects: [] as Array<{ table: string; cols: string }>,
  rpcSelects: [] as Array<{ name: string; cols: string }>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => Promise.resolve({ data: state.tables[table] || [], count: (state.tables[table] || []).length, error: null }).then(res);
        if (prop === "select") return (cols: string) => (state.tableSelects.push({ table, cols: String(cols) }), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: (state.tables[table] || [])[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (token: string) => ({ data: { user: state.users[token] ?? null }, error: null }) },
    from,
    // A relation read is chainable: .rpc(...).select(...).order(...).limit(...). The select is what these cells read.
    rpc: (name: string, args: any) => {
      const run = () =>
        name === "jobs_matching_job_function_filter"
          ? Promise.resolve({ data: state.tables.jobs || [], error: null })
          : Promise.resolve({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null });
      const proxy: any = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") return (res: any) => run().then(res);
          if (prop === "select") return (cols: string) => (state.rpcSelects.push({ name, cols: String(cols) }), proxy);
          return () => proxy;
        },
      });
      return proxy;
    },
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const JOB = {
  id: "33333333-3333-4333-8333-333333333333",
  title: "Senior Engineer",
  company: "Acme Corp",
  location: "Remote",
  category: "engineering",
  job_function_category: "Software/Internet/AI",
  job_function_section: "Backend Engineering",
  remote: true,
  remote_scope: "worldwide",
  country_code: "US",
  job_type: "full-time",
  verified: true,
  posted_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  salary_min: 120000,
  salary_max: 150000,
  currency: "USD",
  salary_period: "year",
  company_id: "co_1",
  status: "active",
  is_active: true,
  companies: { name: "Acme Corp", logo_url: null },
};

let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    JOB_FUNCTION_PILL_FILTER_ENABLED: "true",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.tableSelects = [];
  state.rpcSelects = [];
  state.users = { "tok-pro": { id: "u_pro", email: "pro@example.com", user_metadata: {} } };
  state.tables = {
    jobs: [{ ...JOB }],
    jobs_public: [{ ...JOB, company: "Verified Employer" }],
    subscriptions: [{
      user_id: "u_pro",
      status: "active",
      plan_id: "monthly",
      current_period_end: new Date(Date.now() + 10 * 864e5).toISOString(),
      grace_period_end: null,
      created_at: new Date().toISOString(),
    }],
  };
});

const call = (qs: string) =>
  search(new Request(`https://careermonke.com/api/jobs/search?${qs}`, { headers: { Authorization: "Bearer tok-pro" } }));

describe("a relation read does not ask for the companies embed", () => {
  it("a Pro pill search sends the relation select without companies(...)", async () => {
    await call("jobFunctionPill=Registered%20Nurse&eligibility=off");
    const relationSelects = state.rpcSelects.filter((s) => s.name === "jobs_matching_job_function_filter");
    expect(relationSelects.length).toBeGreaterThan(0);
    for (const s of relationSelects) {
      expect(s.cols, "the relation has no embed to select through").not.toContain("companies(");
    }
    // And it is still the Pro list, not a star: the columns the payload reads are asked for by name.
    expect(relationSelects[0].cols).toContain("apply_url");
    expect(relationSelects[0].cols).toContain("verified");
  });

  it("the same Pro reader on the table path still gets the companies join", async () => {
    await call("q=engineer&eligibility=off");
    const jobsSelects = state.tableSelects.filter((s) => s.table === "jobs");
    expect(jobsSelects.length).toBeGreaterThan(0);
    expect(jobsSelects[0].cols, "the table path keeps the embed it can actually use").toContain("companies(");
  });
});

describe("the selector keeps the 42703 fallback meaningful on both paths", () => {
  it("table: named list, and the fallback keeps the embed", () => {
    expect(proSelectFor({ relationRpc: false, fellBack: false })).toBe(PRO_SELECT);
    expect(proSelectFor({ relationRpc: false, fellBack: true })).toContain("companies(");
  });

  it("relation: named list with no embed, and the fallback is a bare star", () => {
    expect(proSelectFor({ relationRpc: true, fellBack: false })).toBe(PRO_JOB_COLUMNS.join(", "));
    expect(proSelectFor({ relationRpc: true, fellBack: true })).toBe("*");
  });
});
