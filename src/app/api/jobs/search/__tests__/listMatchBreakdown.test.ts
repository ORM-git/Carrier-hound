import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The feed's list rows carried a number with no parts. The detail view reads `matchBreakdown` off the row it was
// handed, so a reader who opened a job from the feed saw an empty breakdown while the pro route's rows had one.
// These rows now carry the parts from the same module the pro route reads, and a guest still carries none.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const run = () => ({ data: state.tables[table] || [], count: (state.tables[table] || []).length, error: null });
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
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

const NOW = Date.now();
const JOB = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Frontend Engineer", company: "Acme", location: "Bengaluru, India", category: "engineering",
  remote: false, remote_scope: null, remote_eligibility: null, country_code: "IN", job_type: "full-time",
  verified: true, posted_at: new Date(NOW - 60_000).toISOString(), created_at: new Date(NOW - 60_000).toISOString(),
  apply_url: "", description: "", skills: ["React"], top_keywords: ["React"], company_id: "co_1",
  status: "active", is_active: true, companies: { name: "Acme", logo_url: null },
};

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
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    jobs: [JOB],
    jobs_public: [JOB],
    // A saved profile is what the score needs to exist at all; without answers there is no number and no parts.
    user_preferences: [{
      user_id: "u_in", roles: ["Frontend Engineer"], experience_level: "senior", remote_preference: "any",
      locations: ["India"], employment_types: ["full-time"], categories: ["engineering"], min_salary: null,
      salary_currency: "INR", eligibility_filter: false, preferred_skills: [],
    }],
    subscriptions: [],
  };
});

describe("feed list rows carry the score's parts", () => {
  it("a signed-in Free reader's rows carry matchBreakdown, from the same module as the number", async () => {
    const body = await (await search(req("http://localhost/api/jobs/search?page=1&pageSize=5&sortBy=newest", "tok-in"))).json();
    const row = body.jobs[0];
    expect(typeof row.matchScore).toBe("number");
    expect(row.matchBreakdown).toBeTruthy();
    for (const part of ["role", "location", "level", "jobType", "recency"]) {
      expect(typeof row.matchBreakdown[part]).toBe("number");
      expect(row.matchBreakdown[part]).toBeGreaterThanOrEqual(0);
      expect(row.matchBreakdown[part]).toBeLessThanOrEqual(100);
    }
  });

  it("a guest's rows carry no number and no parts", async () => {
    const body = await (await search(req("http://localhost/api/jobs/search?page=1&pageSize=6&sortBy=newest"))).json();
    const row = body.jobs[0];
    expect(row.matchScore).toBeNull();
    expect(row.matchBreakdown).toBeNull();
  });
});
