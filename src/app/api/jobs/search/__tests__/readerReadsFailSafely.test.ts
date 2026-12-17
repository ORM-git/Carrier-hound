// The reader's three independent reads now run together. What must NOT change is how each one fails.
//
// Before this change the auth block ran, in order: getServerEntitlement, then a user_preferences read, and later the
// answers builder read the resume profile inside its own try/catch. Three behaviours came out of that, and each is
// pinned here, because a parallel that changes any of them is a user-visible change wearing an optimisation's clothes:
//  - a preferences read that REJECTS reaches the route's catch and marks the entitlement unknown (it is an await inside
//    that try today, so a throw has always landed there);
//  - a preferences read that RESOLVES with an error object is swallowed, and the reader keeps whatever entitlement was
//    read;
//  - a resume read that throws has never been able to drop the reader to the safe preview, because the builder swallowed
//    it. Running the read out here must not promote it into a failure that reaches the catch.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  prefsReject: false,
  prefsError: false,
  subsReject: false,
  resumeReject: false,
  resumeReads: 0,
  prefsReads: 0,
  subsHold: null as null | { promise: Promise<void>; release: () => void },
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
          return () => {
            if (table === "user_preferences") state.prefsReads += 1;
            return b;
          };
        }
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") {
          return async () => {
            if (table === "user_preferences" && state.prefsReject) throw new Error("preferences read failed");
            if (table === "user_preferences" && state.prefsError) return { data: null, error: { message: "boom" } };
            if (table === "subscriptions" && state.subsReject) throw new Error("entitlement read failed");
            if (table === "subscriptions" && state.subsHold) await state.subsHold.promise;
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

// The resume door. Rejects when the test asks it to, so the route's handling of that failure can be seen.
vi.mock("@/lib/onboarding/resumeParse", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/onboarding/resumeParse")>();
  return {
    ...actual,
    loadResumeProfileForRanking: async () => {
      state.resumeReads += 1;
      if (state.resumeReject) throw new Error("resume door failed");
      return null;
    },
  };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const JOB_ID = "66666666-6666-4666-8666-666666666666";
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
  user_id: "u_pro", locations: ["India"], eligibility_filter: true, salary_currency: "INR",
  roles: ["engineer"], experience_level: "senior", remote_preference: "any", employment_types: ["full-time"],
  categories: ["engineering"], min_salary: 100000,
};
const PRO_SUB = { user_id: "u_pro", status: "active", plan_name: "Pro" };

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
  state.prefsReject = false;
  state.prefsError = false;
  state.subsReject = false;
  state.resumeReject = false;
  state.resumeReads = 0;
  state.prefsReads = 0;
  state.subsHold = null;
  delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
  state.users = { "tok-pro": { id: "u_pro", email: "pro@example.com", user_metadata: {} } };
  state.tables = {
    jobs: [{ ...ROW }], jobs_public: [{ ...ROW }], subscriptions: [{ ...PRO_SUB }],
    user_preferences: [{ ...PREFS }],
  };
});

const feed = () => new Request("http://localhost/api/jobs/search?pageSize=2", { headers: { Authorization: "Bearer tok-pro" } });

describe("running the reader reads together does not change how they fail", () => {
  // The saving has to be real, not assumed: while the entitlement read is deliberately held open, the preferences read
  // and the resume read must already have been issued. Sequential code cannot pass this - it would not start the second
  // read until the first one resolved.
  it("issues the preferences and resume reads while the entitlement read is still open", async () => {
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    state.subsHold = { promise: gate, release };
    const pending = search(feed());
    await new Promise((resolve) => setTimeout(resolve, 25));
    const prefsIssuedWhileEntitlementPending = state.prefsReads;
    const resumeIssuedWhileEntitlementPending = state.resumeReads;
    release();
    await pending;
    expect(prefsIssuedWhileEntitlementPending).toBe(1);
    expect(resumeIssuedWhileEntitlementPending).toBe(1);
  });

  it("keeps today's behaviour when the preferences read rejects: the catch marks the entitlement unknown", async () => {
    state.prefsReject = true;
    const res = await search(feed());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entitlementUnknown).toBe(true);
    expect(body.isPro).toBe(false);
  });

  it("keeps today's behaviour when the preferences read resolves with an error: it is swallowed, the reader stays Pro", async () => {
    state.prefsError = true;
    const res = await search(feed());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isPro).toBe(true);
    expect(body.entitlementUnknown).toBeUndefined();
  });

  it("keeps today's behaviour when the entitlement read throws: the answer is a Free preview, not an error", async () => {
    state.subsReject = true;
    const res = await search(feed());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isPro).toBe(false);
  });

  it("keeps today's behaviour when the resume read throws: no number, and the reader is not dropped to the safe preview", async () => {
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    state.resumeReject = true;
    const res = await search(feed());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(state.resumeReads).toBe(1);
    expect(body.entitlementUnknown).toBeUndefined();
    const rows = body.jobs || [];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.matchScore ?? null).toBeNull();
    }
  });
});
