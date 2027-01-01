// The reader's preferences are read once, and the score gets every column it used to read for itself.
//
// Measured on ac2a81ec61c1 as a Free reader with a resume: the signed-in feed spends 1853-2704ms after the database has
// answered at pageSize=1 and 1835-1843ms at pageSize=50 - flat in row count, so the cost is per request, not per row. One
// of those per-request costs was reading user_preferences twice: once in the auth block for the eligibility filter and
// currency, then again inside loadDisplayScoreAnswers for the score's own inputs. The builder already accepts a row the
// caller read (its `preloaded` parameter), and the route never passed it.
//
// Three things have to hold, and each has a case:
// 1. one read on the happy path, not two;
// 2. the widened select carries every column the builder would otherwise have read, by name - a missing column would
//    leave the builder scoring a row without that input, silently changing a score;
// 3. when that read fails, the builder reads for itself instead of being handed an empty row. The executor broke exactly
//    that guard and the first two cases stayed green, which is why it is pinned separately here.
// Until 1 Jan 2027 case 3 also covered a read that answered "no row". The builder's second read of the same table gives
// the same answer, so it bought nothing and cost every such reader a wait (noPreferencesRowReadOnce.test.ts).
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  prefsReads: [] as string[],
  prefsError: false,
  prefsEmpty: false,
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
        if (prop === "select") {
          return (cols: string) => {
            if (table === "user_preferences") state.prefsReads.push(String(cols));
            return b;
          };
        }
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") {
          return async () => {
            if (table === "user_preferences" && state.prefsError) {
              return { data: null, error: { message: "column user_preferences.roles does not exist", code: "42703" } };
            }
            if (table === "user_preferences" && state.prefsEmpty) {
              return { data: null, error: null };
            }
            return { data: run().data[0] ?? null, error: null };
          };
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

const JOB_ID = "55555555-5555-4555-8555-555555555555";
const ROW = {
  id: JOB_ID, title: "Senior Engineer", company: "Acme Corp", location: "Bengaluru, India", category: "engineering",
  remote: false, remote_scope: null, remote_eligibility: null, country_code: "IN", country: "India",
  job_type: "full-time", verified: true, posted_at: "2026-12-01T00:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z",
  first_seen_at: "2026-12-01T00:00:00.000Z", salary_min: 120000, salary_max: 150000, currency: "INR",
  salary_period: "year", salary_text: "INR 12L", top_keywords: [], company_id: "co_1", status: "active",
  is_active: true, description: "", skills: ["react"], apply_url: "https://acme.invalid/apply",
  companies: { name: "Acme Corp", logo_url: null, domain: "acme.invalid" },
};
const PREFS = {
  user_id: "u_free", locations: ["India"], eligibility_filter: true, salary_currency: "INR",
  roles: ["engineer"], experience_level: "senior", remote_preference: "any", employment_types: ["full-time"],
  categories: ["engineering"], min_salary: 100000,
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
  state.prefsReads = [];
  state.prefsError = false;
  state.prefsEmpty = false;
  state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
  state.tables = {
    jobs: [{ ...ROW }], jobs_public: [{ ...ROW }], subscriptions: [],
    user_preferences: [{ ...PREFS }],
  };
});

const feed = () => new Request("http://localhost/api/jobs/search?pageSize=2", { headers: { Authorization: "Bearer tok-free" } });

describe("one preferences read feeds both the filter and the score", () => {
  it("reads user_preferences exactly once for a signed-in feed request", async () => {
    await search(feed());
    expect(state.prefsReads.length).toBe(1);
  });

  it("asks for every column the answers builder would otherwise have read for itself", async () => {
    await search(feed());
    expect(state.prefsReads.length).toBeGreaterThan(0);
    const select = state.prefsReads[0];
    for (const column of [
      "roles", "experience_level", "remote_preference", "locations",
      "employment_types", "categories", "min_salary", "salary_currency", "eligibility_filter",
    ]) {
      expect(select, `missing ${column}`).toContain(column);
    }
  });

  // A read that fails must not be turned into an empty row: the builder has to make its own attempt, which is the
  // behaviour before this patch and the only one that cannot quietly score a reader with no preferences at all.
  it("lets the builder read for itself when the preferences read fails", async () => {
    state.prefsError = true;
    await search(feed());
    expect(state.prefsReads.length).toBe(2);
  });

  // A read that succeeds and finds nothing is an answer, not a failure: asking again cannot find more.
  it("does not read again when the preferences read answers that there is no row", async () => {
    state.prefsEmpty = true;
    await search(feed());
    expect(state.prefsReads.length).toBe(1);
  });
});
