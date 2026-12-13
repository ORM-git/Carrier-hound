// The Job Function v2 gate, asserted on what the route DOES rather than on the shape of its source.
//
// The old version of this assertion grepped `src/app/api/jobs/search/route.ts` for the literal text
// `if (jobFunctionExpr) { ... } else if (category && category !== "all") {`. Renaming those locals for the relaxation
// ladder (owner, 13 Dec) broke it while the behaviour was untouched, which is the failure mode of every source-shape
// test: it reports a tidy-up as a regression, and the fix that suggests itself - updating the string - teaches nobody
// anything. This runs the route twice and compares the filter clause it actually sends.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, users: {} as Record<string, any>, ors: [] as string[], ins: [] as Array<[string, unknown[]]> }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (state.ins.push([c, v]), preds.push((r) => v.includes(r[c])), b);
        if (prop === "or") return (expr: string) => (state.ors.push(expr), preds.push(() => true), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "order") return () => b;
        if (prop === "range") return () => b;
        if (prop === "limit") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => ({ data: { user: state.users[t] ?? null }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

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
  delete process.env.JOB_FUNCTION_FILTER_V2_ENABLED;
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.ors = [];
  state.ins = [];
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
    jobs: [],
    jobs_public: [],
  };
});

const run = async () => {
  const res = await search(new Request("http://localhost/api/jobs/search?category=cyber-security&page=1&pageSize=10&sortBy=newest", {
    headers: { Authorization: "Bearer tok-in" },
  }));
  return res;
};

const categoryClauses = () => [...state.ors, ...state.ins.map(([c, v]) => `${c}.in.(${v.join(",")})`)];

describe("the Job Function v2 gate, asserted on the clause the route sends", () => {
  it("flag OFF keeps the old branches: the category is matched on stored values, with no title hints", async () => {
    await run();
    const clauses = categoryClauses().join(" | ");
    expect(clauses).toMatch(/category\.in\.\(|category\.eq\./);
    // The v2 helper's whole-word title hints are what the old path does not have.
    expect(clauses).not.toContain("title.ilike.%security%");
  });

  it("flag ON goes through the helper: the same category also matches its title hints", async () => {
    process.env.JOB_FUNCTION_FILTER_V2_ENABLED = "true";
    await run();
    const clauses = categoryClauses().join(" | ");
    expect(clauses).toContain("title.ilike.%security%");
  });
});
