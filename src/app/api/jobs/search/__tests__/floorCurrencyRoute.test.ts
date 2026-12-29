// A profile with a salary floor and no currency used to send null here, and salaryMinToUsdYearly read null as USD:
// an Indian reader's 8,40,000 rupee floor became a 8,40,000 dollar floor, which passes almost every row. #1477 gave
// the number its own currency on the wire; this is the profile that has no currency to send.
//
// The three cases are the reproduction the fix has to hold, and they are asserted on the query the route actually
// builds - the salary clause's converted threshold - not on the resolver, so deleting the resolver call turns them red.
//
// 29 Dec 2026, main's option-2 ruling: the floor is applied ONLY in the comparing mode. With
// SALARY_MIN_NORMALIZED_ENABLED off, applySalaryMin emits no floor clause at all (an INR figure compared against a
// USD-yearly number cannot be made correct), so there is no threshold on the wire to assert on. This file therefore
// runs with the flag ON, which is the mode these cells were always about, and reads the branch for the row's own
// currency out of the ON expression: the correct reading of an Indian profile's 8,40,000 floor is
// and(currency.eq.INR,salary_period.eq.yearly,salary_min.gte.840000), and the #1477 defect is the same branch carrying
// 840000 * 83.2, the rupee figure read as dollars and then converted.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";
import { STATIC_FX_RATES } from "@/lib/salary/fx";

const state = vi.hoisted(() => ({
  orClauses: [] as string[],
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
        if (prop === "or") {
          return (clause: string) => {
            state.orClauses.push(String(clause));
            return b;
          };
        }
        if (prop === "select") return () => b;
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v]), b);
        if (prop === "gte" || prop === "lte" || prop === "ilike" || prop === "is") return () => b;
        if (prop === "order") return () => b;
        if (prop === "limit" || prop === "range") return () => b;
        if (prop === "maybeSingle" || prop === "single") {
          return async () => ({ data: run().data[0] ?? null, error: null });
        }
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

const JOB_ID = "66666666-6666-4666-8666-666666666666";
const ROW = {
  id: JOB_ID, title: "Senior Engineer", company: "Acme Corp", location: "Bengaluru, India", category: "engineering",
  remote: false, remote_scope: null, remote_eligibility: null, country_code: "IN", country: "India",
  job_type: "full-time", verified: true, posted_at: "2026-12-01T00:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z",
  first_seen_at: "2026-12-01T00:00:00.000Z", salary_min: 1200000, salary_max: 1500000, currency: "INR",
  salary_period: "year", salary_text: "INR 12L", top_keywords: [], company_id: "co_1", status: "active",
  is_active: true, description: "", skills: ["react"], apply_url: "https://acme.invalid/apply",
  companies: { name: "Acme Corp", logo_url: null, domain: "acme.invalid" },
};

const FLOOR = 840000;

const basePrefs = {
  user_id: "u_reader", locations: ["India"], eligibility_filter: true,
  roles: ["engineer"], experience_level: "senior", remote_preference: "any", employment_types: ["full-time"],
  categories: ["engineering"], min_salary: FLOOR,
};

let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    SALARY_MIN_NORMALIZED_ENABLED: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

afterAll(() => { delete process.env.SALARY_MIN_NORMALIZED_ENABLED; });

beforeEach(() => {
  state.orClauses = [];
  state.users = { "tok-reader": { id: "u_reader", email: "reader@example.com", user_metadata: {} } };
  state.tables = {
    jobs: [{ ...ROW }], jobs_public: [{ ...ROW }], subscriptions: [],
    user_preferences: [{ ...basePrefs, salary_currency: null, country_code: null }],
  };
});

// The salary clause the route built, or "" when it built none.
const salaryClause = () => state.orClauses.find((c) => c.includes("salary_min.gte.")) || "";
// The threshold the clause emits for one row currency and period, or NaN when it emits no such branch.
const branch = (cur: string, period = "yearly") => {
  const m = salaryClause().match(new RegExp(`and\\(currency\\.eq\\.${cur},salary_period\\.eq\\.${period},salary_min\\.gte\\.([\\d.]+)\\)`));
  return m ? Number(m[1]) : NaN;
};

const request = (query: string) =>
  new Request(`http://localhost/api/jobs/search?pageSize=2&salaryMin=${FLOOR}${query}`, {
    headers: { Authorization: "Bearer tok-reader" },
  });

describe("a floor with no currency reads in the reader's own currency", () => {
  it("reads an Indian profile's floor in rupees, not dollars", async () => {
    state.tables.user_preferences = [{ ...basePrefs, salary_currency: null, country_code: "IN" }];
    await search(request(""));
    // The rupee branch carries the rupee figure itself: the floor was read in INR and converted to USD-yearly, then
    // converted back into each row currency by the same static rate.
    expect(branch("INR")).toBe(FLOOR);
    // #1477, the defect these cells exist for: the rupee figure read as dollars, then converted - 83.2x too high.
    expect(branch("INR")).not.toBeCloseTo(FLOOR * STATIC_FX_RATES.INR, 0);
    // And the USD branch is the USD-yearly value the whole expression is built from.
    expect(branch("USD")).toBeCloseTo(FLOOR / STATIC_FX_RATES.INR, 1);
  });

  it("reads a profile in a country whose currency is not USD in that currency", async () => {
    state.tables.user_preferences = [{ ...basePrefs, salary_currency: null, country_code: "GB" }];
    await search(request(""));
    expect(branch("GBP")).toBe(FLOOR);
    expect(branch("GBP")).not.toBeCloseTo(FLOOR * STATIC_FX_RATES.GBP, 0);
  });

  it("falls back to USD only when the profile has no country either", async () => {
    await search(request(""));
    expect(branch("USD")).toBe(FLOOR);
    expect(branch("INR")).toBeCloseTo(FLOOR * STATIC_FX_RATES.INR, 0);
  });

  it("keeps a currency the request names over the profile's country", async () => {
    state.tables.user_preferences = [{ ...basePrefs, salary_currency: null, country_code: "IN" }];
    await search(request("&salaryCurrency=GBP"));
    expect(branch("GBP")).toBe(FLOOR);
    // The floor was read in GBP, so every other branch is that value converted - the rupee branch included.
    expect(branch("INR")).toBeCloseTo((FLOOR / STATIC_FX_RATES.GBP) * STATIC_FX_RATES.INR, 0);
  });
});
