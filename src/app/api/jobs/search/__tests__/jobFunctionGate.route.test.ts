// The Job Function v2 gate, asserted on what the route DOES rather than on the shape of its source.
//
// The old version of this assertion grepped `src/app/api/jobs/search/route.ts` for the literal text
// `if (jobFunctionExpr) { ... } else if (category && category !== "all") {`. Renaming those locals for the relaxation
// ladder (owner, 13 Dec) broke it while the behaviour was untouched, which is the failure mode of every source-shape
// test: it reports a tidy-up as a regression, and the fix that suggests itself - updating the string - teaches nobody
// anything. This runs the route twice and compares the filter clause it actually sends.
import { beforeAll, beforeEach, describe, expect, it, vi, afterAll } from "vitest";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, any>,
  groups: [] as Array<{ table: string; ors: string[]; ins: Array<[string, unknown[]]> }>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    // One group per builder: a request issues several queries (the strict page, one per rung, then the tail), and the
    // point of this file is which of them still carries the category. The table is recorded so the assertions can
    // name the jobs queries instead of guessing from the clause text.
    const group = { table, ors: [] as string[], ins: [] as Array<[string, unknown[]]> };
    state.groups.push(group);
    const preds: Array<(r: any) => boolean> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (group.ins.push([c, v]), preds.push((r) => v.includes(r[c])), b);
        if (prop === "or") return (expr: string) => (group.ors.push(expr), preds.push(() => true), b);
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
  state.groups = [];
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
    jobs: [],
    jobs_public: [],
  };
});

const run = async () => {
  const res = await search(new Request("http://localhost/api/jobs/search?category=engineering&page=1&pageSize=10&sortBy=newest", {
    headers: { Authorization: "Bearer tok-in" },
  }));
  return res;
};

// A group "carries the category" when it sent a category predicate, either through the v2 helper's or-expression
// (`category.in.(...)`) or through the legacy in()/eq() branches.
const carriesCategory = (g: { ors: string[]; ins: Array<[string, unknown[]]> }) =>
  g.ors.some((e) => e.includes("category.in.(") || e.includes("category.eq.") || e.includes("category.ilike."))
  || g.ins.some(([c]) => c === "category");

describe("the Job Function v2 gate, asserted on the clause the route sends", () => {
  it("flag OFF keeps the old branches: the category is matched on stored values, with no title hints", async () => {
    await run();
    const strict = state.groups.find(carriesCategory);
    expect(strict, "the strict page must carry the category").toBeTruthy();
    expect(strict!.ors.join(" | ")).not.toContain("title.ilike.%security%");
  });

  it("flag ON goes through the helper: the same category also matches its title hints", async () => {
    process.env.JOB_FUNCTION_FILTER_V2_ENABLED = "true";
    await run();
    const strict = state.groups.find(carriesCategory);
    expect(strict, "the strict page must carry the category").toBeTruthy();
    expect(strict!.ors.join(" | ")).toContain("category.in.(");
  });

  it("only the tail drops the category, and only after the rung this request stepped", async () => {
    // Owner, 13 Dec: the category is not a relaxation rung. Two different facts have to be told apart here, because
    // they look identical in a query log: "no rung drops the category" (the rung query still carries it while it drops
    // the filter it relaxes) and "only the tail drops it, after every rung" (exactly one query does, and it is the last
    // one). The earlier version of this case asserted neither: on an empty table nothing steps, so a query that
    // dropped the category and a ladder that never ran were indistinguishable.
    process.env.JOB_FUNCTION_FILTER_V2_ENABLED = "true";
    process.env.TIER_CONTINUATION_ENABLED = "true";
    // A corpus that makes the ladder step and then the tail run: one strict row, one row the job-type rung can admit,
    // and nothing else, so the page stays short through both.
    const strict = {
      id: "00000000-0000-4000-8000-000000000101", title: "Backend Engineer", company: "Acme", location: "Bengaluru, India",
      category: "engineering", remote: false, remote_scope: "onsite", remote_eligibility: null, country_code: "IN", job_type: "full-time",
      verified: true, posted_at: "2026-12-13T10:00:00.000Z", created_at: "2026-12-13T10:00:00.000Z", apply_url: "", description: "",
      skills: [], top_keywords: [], company_id: "co_1", status: "active", is_active: true, salary_min: null, salary_max: null,
      currency: null, salary_period: null, salary_text: null, companies: { name: "Acme", logo_url: null },
    };
    const partTime = { ...strict, id: "00000000-0000-4000-8000-000000000102", title: "Frontend Engineer", job_type: "part-time", posted_at: "2026-12-12T10:00:00.000Z", created_at: "2026-12-12T10:00:00.000Z" };
    state.tables.jobs = [strict, partTime];
    state.tables.jobs_public = [strict, partTime];
    const res = await search(new Request("http://localhost/api/jobs/search?category=engineering&jobType=full-time&page=1&pageSize=10&sortBy=newest", {
      headers: { Authorization: "Bearer tok-in" },
    }));
    const body: any = await res.json();
    // A read by primary key asks which rows an earlier state served (row 48). It is not a page read, so it is left out.
    const jobsGroups = state.groups.filter((g) => (g.table === "jobs" || g.table === "jobs_public") && !g.ins.some(([column]) => column === "id"));
    // Three shapes, named by what each query does with the two filters:
    //   strict  carries the category and the job type
    //   rung    carries the category, drops the job type (the one filter it relaxes)
    //   tail    carries neither: the state past every rung
    const carriesJobType = (g: { ors: string[] }) => g.ors.some((e) => e.includes("job_type."));
    const strictQueries = jobsGroups.filter((g) => carriesCategory(g) && carriesJobType(g));
    const rungQueries = jobsGroups.filter((g) => carriesCategory(g) && !carriesJobType(g));
    const tailQueries = jobsGroups.filter((g) => !carriesCategory(g) && !carriesJobType(g));
    expect(strictQueries.length, "the strict page carries the category and the job type").toBe(1);
    expect(rungQueries.length, "the job-type rung carries the category").toBe(1);
    // The rung is the one that gave way: the job-type filter is gone and the category is not.
    expect(rungQueries[0].ors.join(" | ")).not.toContain("job_type.");
    // Only the tail drops the category, and it is the last query of the request.
    expect(tailQueries.length, "only the tail drops the category").toBe(1);
    expect(jobsGroups[jobsGroups.length - 1], "the tail is the last query of the request").toBe(tailQueries[0]);
    // Nothing claimed the category as a relaxation: it is not a rung, and the response's own summary must not say so.
    expect(body.relaxed?.rungs ?? []).not.toContain("category");
  });
});
