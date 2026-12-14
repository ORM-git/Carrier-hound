import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

// The staffing-agency exclusion has two implementations on purpose:
//   - with CM_COMPANY_FILTERS_RPC=1 and the migration applied, one boolean on companies, carried by the same
//     relation-returning RPC the industry filter already uses (two relation RPCs cannot be combined);
//   - with the flag off, the curated name list it uses today, matched against jobs.company.
// This suite pins which one a request takes, that the flag never leaves both on (which would double-filter and
// hide rows for no stated reason), and that the RPC arguments are exactly the ones the SQL declares.

const state = vi.hoisted(() => ({
  rpcCalls: [] as Array<{ name: string; args: any }>,
  filters: [] as Array<{ op: string; args: any[] }>,
}));

vi.mock("@supabase/supabase-js", () => {
  function builder() {
    const run = () => ({ data: [], count: 0, error: null });
    const b: any = new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
          if (prop === "not" || prop === "or" || prop === "eq" || prop === "ilike" || prop === "in" || prop === "gte" || prop === "limit" || prop === "range" || prop === "order" || prop === "select")
            return (...args: any[]) => {
              state.filters.push({ op: prop, args });
              return b;
            };
          return () => b;
        },
      }
    );
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "a@b.c", user_metadata: {} } }, error: null }) },
    from: () => builder(),
    // supabase-js returns a thenable builder, not a promise: the route chains .select().or() on it directly.
    rpc: (name: string, args: any) => {
      state.rpcCalls.push({ name, args });
      return builder();
    },
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const url = (extra: string) => `https://cm.test/api/jobs/search?pageSize=25&eligibility=off${extra}`;
const req = (extra: string) => new Request(url(extra), { headers: { Authorization: "Bearer tok-in" } });
let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    PREFERENCE_EXCLUSIONS_ENABLED: "true",
    CM_INDUSTRY_FILTER_RPC: "1",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.rpcCalls = [];
  state.filters = [];
  delete process.env.CM_COMPANY_FILTERS_RPC;
});
afterEach(() => {
  delete process.env.CM_COMPANY_FILTERS_RPC;
});

const run = async (extra: string) => {
  const res = await search(req(extra));
  // The mocked relation returns no rows; the status is what this suite asserts on (a 503 would mean the route
  // refused to combine filters, which is a different contract).
  expect([200, 204]).toContain(res.status);
};

const companyFilterCall = () => state.rpcCalls.find((c) => c.name === "jobs_matching_company_filters");
const nameListApplied = () => state.filters.some((f) => f.op === "not" && f.args[0] === "company" && f.args[1] === "imatch");

describe("staffing agency exclusion", () => {
  it("flag off: keeps the curated name list and never calls the company-filters RPC", async () => {
    await run("&excludeStaffing=true");
    expect(companyFilterCall()).toBeUndefined();
    expect(nameListApplied()).toBe(true);
  });

  it("flag on: the exclusion is one boolean on companies, passed as the RPC's third argument", async () => {
    process.env.CM_COMPANY_FILTERS_RPC = "1";
    await run("&excludeStaffing=true");
    const call = companyFilterCall();
    expect(call).toBeTruthy();
    expect(call!.args).toEqual({ p_include_industries: [], p_exclude_industries: [], p_type_include: [], p_type_exclude: [], p_exclude_staffing: true });
    // Exactly one implementation runs: the name list must not also be applied on top of the flag.
    expect(nameListApplied()).toBe(false);
  });

  it("flag on with the industry and company-type axes: all of them travel in the one relation call", async () => {
    process.env.CM_COMPANY_FILTERS_RPC = "1";
    // The company-type axis has its own readiness flag; without it the params are ignored by design.
    process.env.CM_COMPANY_TYPE_FILTER_RPC = "1";
    // industries = the sector taxonomy (companies.industry); companyTypes = the four buckets (companies.category).
    await run(
      `&excludeStaffing=true&industriesInclude=${encodeURIComponent(JSON.stringify(["software-saas"]))}&industriesExclude=${encodeURIComponent(
        JSON.stringify(["hr-recruiting"])
      )}&companyTypesInclude=${encodeURIComponent(JSON.stringify(["OTHER_STARTUPS"]))}&companyTypesExclude=${encodeURIComponent(
        JSON.stringify(["MNC_BIGTECH"])
      )}`
    );
    delete process.env.CM_COMPANY_TYPE_FILTER_RPC;
    expect(companyFilterCall()!.args).toEqual({
      p_include_industries: ["software-saas"],
      p_exclude_industries: ["hr-recruiting"],
      p_type_include: ["OTHER_STARTUPS"],
      p_type_exclude: ["MNC_BIGTECH"],
      p_exclude_staffing: true,
    });
  });

  it("flag on but the toggle off: no company-filters call at all, so a plain feed keeps its table read", async () => {
    process.env.CM_COMPANY_FILTERS_RPC = "1";
    await run("");
    expect(companyFilterCall()).toBeUndefined();
    expect(nameListApplied()).toBe(false);
  });
});
