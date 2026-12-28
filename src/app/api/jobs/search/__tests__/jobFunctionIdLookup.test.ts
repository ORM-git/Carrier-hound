// Row 403: the job-function filter must narrow an id lookup, and the answer must say whether it applied.
//
// Measured on production build 683acffbe0a0 (commit 34c6165, built 2026-12-26T09:38:40Z): /api/jobs/search?id=<uuid>
// returned the same single row under no category, Consulting, Legal Services and Software/Internet/AI, and the response
// carried no field saying the filter had not been applied. The cause was structural: the id branch returned before the
// job-function parameter was parsed, so the filter could not apply there even in principle.
//
// These cells are the closure criterion the checklist row names: 0 rows for a category the job is not in, 1 for the one
// it is in, and a field that says which of the two happened, including when the filter could not apply at all.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, any>,
}));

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
        if (prop === "select") return () => b;
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "gte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "not") return (c: string, op: string, v: string) => (preds.push((r) => !(op === "ilike" && String(r[c] ?? "").toLowerCase().includes(v.replace(/^%|%$/g, "").toLowerCase()))), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order" || prop === "limit" || prop === "range") return () => b;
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

const NOW = Date.now();
const ROW = {
  id: "4ae831ff-a5dd-46a7-a8a6-c74568030290",
  title: "AI Business Strategy Associate",
  company: "HRtechX",
  location: "London, United Kingdom",
  category: "other",
  remote: false,
  remote_scope: "onsite",
  remote_eligibility: null,
  country_code: "GB",
  job_type: "full-time",
  verified: true,
  posted_at: new Date(NOW).toISOString(),
  created_at: new Date(NOW).toISOString(),
  apply_url: "",
  description: "",
  skills: [],
  top_keywords: [],
  company_id: "co_1",
  status: "active",
  is_active: true,
  salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null,
  // The stamp the filter reads. There is no `job_function` column on public.jobs at all.
  job_function_category: "Consulting",
  job_function_section: "Business Strategy & Management Consulting",
  companies: { name: "HRtechX", logo_url: null },
};

let search: (r: Request) => Promise<Response>;
const lookup = (qs: string) =>
  search(new Request(`http://localhost/api/jobs/search?${qs}&eligibility=off`, { headers: { Authorization: "Bearer tok-in" } }));

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    JOB_FUNCTION_PILL_FILTER_ENABLED: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
    jobs: [{ ...ROW }],
    jobs_public: [{ ...ROW }],
    job_descriptions: [],
    job_function_pill_map: [],
  };
});

describe("row 403: the job-function filter narrows an id lookup", () => {
  it("serves the row under the category it is in", async () => {
    const res = await lookup(`id=${ROW.id}&jobFunctionCategory=Consulting`);
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect((body.jobs || []).length, "the row's own category serves it").toBe(1);
    expect(body.jobFunctionFilter, "and the answer says the filter applied").toBe("applied");
  });

  it("serves no row under a category the job is not in", async () => {
    // The symptom the row was filed on: this answered the same single row as no filter at all.
    const res = await lookup(`id=${ROW.id}&jobFunctionCategory=Legal%20Services`);
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect(body.jobs, "a row outside the pick is not served by an id lookup").toEqual([]);
    expect(body.jobLookup, "and the empty answer keeps its existing marker").toBe("not-found");
    expect(body.jobFunctionFilter).toBe("applied");
  });

  it("serves the row and says no filter was asked for", async () => {
    const res = await lookup(`id=${ROW.id}`);
    const body: any = await res.json();
    expect((body.jobs || []).length).toBe(1);
    expect(body.jobFunctionFilter).toBe("not-applied:not-requested");
  });

  it("narrows by section on the same read", async () => {
    const inSection = await (await lookup(`id=${ROW.id}&jobFunctionSection=Business%20Strategy%20%26%20Management%20Consulting`)).json() as any;
    expect((inSection.jobs || []).length).toBe(1);
    const outSection = await (await lookup(`id=${ROW.id}&jobFunctionSection=Inside%20Sales`)).json() as any;
    expect(outSection.jobs).toEqual([]);
    expect(outSection.jobFunctionFilter).toBe("applied");
  });
});

describe("row 403: a guest is filtered too, and told the filter applied", () => {
  it("answers no row under a category the job is not in, without an auth token", async () => {
    // A guest reads through the same server key, so the column predicate is available to them; what the row measured
    // anonymously was the id branch skipping the filter, not a tier rule. This is the read that was unfiltered on
    // build 683acffbe0a0.
    const res = await search(new Request(`http://localhost/api/jobs/search?id=${ROW.id}&jobFunctionCategory=Legal%20Services&eligibility=off`));
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect(body.jobs, "the pick excludes this row for a guest as well").toEqual([]);
    expect(body.jobFunctionFilter).toBe("applied");
  });

  it("serves the row under its own category for a guest", async () => {
    const res = await search(new Request(`http://localhost/api/jobs/search?id=${ROW.id}&jobFunctionCategory=Consulting&eligibility=off`));
    const body: any = await res.json();
    expect((body.jobs || []).length).toBe(1);
    expect(body.jobFunctionFilter).toBe("applied");
  });
});

describe("row 403: the pill pick, which an id lookup cannot carry", () => {
  it("serves the row and names the reason rather than dropping it silently", async () => {
    // The sheet writes category, section and pill together, so a specific-role pick arrives with a pill and
    // `idJobFunctionColumnArgs` is null: the relation function is what a pill needs and an id lookup does not call it.
    const res = await lookup(`id=${ROW.id}&jobFunctionPill=Clinical%20Research%20Associate`);
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect((body.jobs || []).length, "the row is still served").toBe(1);
    expect(body.jobFunctionFilter, "and the answer says the pill could not apply").toBe("not-applied:pill");
  });
});

describe("row 403: the list path names a rung that dropped the pick", () => {
  it("reports not-applied:rung when the widened row carries the job_function relaxation", async () => {
    // The ladder widens a short pick and serves a row the pick excludes; that row's provenance says which rung gave way,
    // and the response's field has to agree with it. Same fixture shape as jobFunctionSectionPath.test.ts.
    const NURSE = {
      ...ROW,
      id: "00000000-0000-4000-8000-000000000201",
      title: "Registered Nurse",
      job_function_category: "Healthcare",
      job_function_section: "Clinical & Regulatory",
      category: "healthcare",
    };
    const NURSE2 = { ...NURSE, id: "00000000-0000-4000-8000-000000000202", title: "Senior Nurse" };
    const SALES = {
      ...ROW,
      id: "00000000-0000-4000-8000-000000000203",
      title: "Account Executive",
      job_function_category: "Sales",
      job_function_section: "Inside Sales",
      category: "sales",
    };
    state.tables.jobs = [NURSE, NURSE2, SALES];
    state.tables.jobs_public = [NURSE, NURSE2, SALES];
    const res = await search(new Request(
      "http://localhost/api/jobs/search?pageSize=25&page=1&jobFunctionSection=Clinical%20%26%20Regulatory&eligibility=off",
      { headers: { Authorization: "Bearer tok-in" } },
    ));
    const body: any = await res.json();
    expect(res.status).toBe(200);
    const served = body.jobs || [];
    const widened = served.find((j: any) => String(j.id) === SALES.id);
    expect(widened, "the ladder served a row the pick excludes, or this cell proves nothing").toBeTruthy();
    expect(widened.tierProvenance?.relaxations ?? [], "and that row names the job_function rung").toContain("job_function");
    expect(body.jobFunctionFilter, "so the response says the pick did not apply to everything served").toBe("not-applied:rung");
  });
});
