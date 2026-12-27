import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The feed's list rows carried a number with no parts. The detail view reads `matchBreakdown` off the row it was
// handed, so a reader who opened a job from the feed saw a percentage with nothing behind it, while the same job
// fetched by id (and the pro list) carried the parts. The Free preview mapper now carries them too, from the same
// module the pro list reads, so the card, the detail view and the number cannot say different things.
//
// A reader with no parsed resume has no number at all (owner, 14 Dec: the number is the resume against the job), so
// the harness gives the reader a confirmed resume row: without it this test would assert "no parts" over a row that
// also has no score, which cannot tell the defect from the empty state.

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
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

const NOW = Date.now();
const JOB = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Frontend Engineer", company: "Acme", location: "Bengaluru, India", category: "engineering",
  remote: false, remote_scope: null, remote_eligibility: null, country_code: "IN", job_type: "full-time",
  verified: true, posted_at: new Date(NOW - 60_000).toISOString(), created_at: new Date(NOW - 60_000).toISOString(),
  apply_url: "", description: "React, TypeScript and Next.js", skills: ["React", "TypeScript", "Next.js"], top_keywords: ["React"],
  company_id: "co_1", status: "active", is_active: true, companies: { name: "Acme", logo_url: null },
};

const req = (url: string, token?: string) => new Request(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // The resume door: the number is the resume against the job, so the reader needs one for a number to exist.
    NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    jobs: [JOB],
    jobs_public: [JOB],
    user_preferences: [{
      user_id: "u_in", roles: ["Frontend Engineer"], experience_level: "senior", remote_preference: "any",
      locations: ["India"], employment_types: ["full-time"], categories: ["engineering"], min_salary: null,
      salary_currency: "INR", eligibility_filter: false, preferred_skills: ["React"],
    }],
    // A confirmed resume row, the Resume-page door the ranker reads.
    candidate_profiles: [{
      confirmed_at: "2026-11-20T00:00:00Z",
      headline: "Frontend Engineer",
      location: "Bengaluru",
      skills: ["React", "TypeScript", "Next.js"],
      experience_json: [{ role: "Frontend Engineer", startDate: "2020-01", endDate: "2024-01" }],
      education_json: [],
    }],
    subscriptions: [],
  };
});

describe("feed list rows carry the score's parts", () => {
  it("a signed-in Free reader's rows carry matchBreakdown, from the same module as the number", async () => {
    const body = await (await search(req("http://localhost/api/jobs/search?page=1&pageSize=5&sortBy=newest", "tok-in"))).json();
    const row = body.jobs[0];
    // The number exists, so this is the defect being measured and not the empty state.
    expect(typeof row.matchScore).toBe("number");
    expect(row.matchBreakdown).toBeTruthy();
    // The parts the card shows: each one a whole percentage of its own maximum, or null where the job or the resume
    // is silent. Recency is always stated.
    for (const part of ["skills", "experience", "seniority", "industry"]) {
      const v = row.matchBreakdown[part];
      expect(v === null || typeof v === "number").toBe(true);
      if (typeof v === "number") {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(100);
      }
    }
    expect(typeof row.matchBreakdown.recency).toBe("number");
    // One input (owner, 21 Dec): this posting lists three skills and the reader's resume lists the same three, so the
    // number counts a skills part. The parts must count it as well, or the card prints a number that its own
    // explanation cannot account for - the shape the owner reported as 93% expanding to one line.
    //
    // The fixture carried two skills until the evidence minimum (SKILLS_EVIDENCE_MIN = 3) landed: a two-skill posting
    // is no longer evidence of fit, so this row's skills part became unstated and the cell below was asserting a number
    // over a row that had honestly stopped carrying one. `null` is what an unstated part is on the wire, and
    // `typeof null` is "object" - which is what the cell was reading. A third skill, present in the resume too, is what
    // puts the posting back over the minimum so the cell can show the fact it asserts.
    expect(typeof row.matchBreakdown.skills).toBe("number");
    // The bars the card draws come from `shares`, and they must add up to the number beside them (owner, 21 Dec, option
    // (a)). This is the boundary cell: the shares are recorded in a WeakMap beside the scorer's breakdown on the server
    // and turned into this explicit field at response time, so a value that never crossed the wire would leave the card
    // drawing nothing while every lib-level test stayed green.
    const shares = row.matchBreakdown.shares;
    expect(shares, "the served row carries no shares, so the card has nothing to draw").toBeTruthy();
    const shareSum = ["skills", "experience", "seniority", "industry"].reduce((n, k) => n + (shares[k] || 0), 0);
    expect(shareSum, "the served bars do not add up to the served number").toBe(row.matchScore);
    // And the skills part is really in there: this posting lists three skills and the resume lists the same three, so
    // a Free reader's number counts a skills share that a stripped explanation would have hidden (fix 1, across the wire).
    expect(shares.skills).toBeGreaterThan(0);
  });

  it("a guest's rows carry no number and no parts", async () => {
    const body = await (await search(req("http://localhost/api/jobs/search?page=1&pageSize=6&sortBy=newest"))).json();
    const row = body.jobs[0];
    expect(row.matchScore).toBeNull();
    expect(row.matchBreakdown).toBeNull();
  });
});
