// The card and the detail score the same job over the same posting text.
//
// The score reads the posting's description (src/lib/matcher/scoring.ts PAID_SCORE_INPUT_COLUMNS), and jobs.description
// is empty for almost every row - the route's own comment records 60 of 60 newest rows - so the text has to come from
// job_descriptions. The single-id branch has always read it for a reader with resume signals; the feed branch read it
// only for Pro. Measured on build ac2a81ec61c1 after the skills column landed: 2 of 50 rows still disagreed between the
// feed and the by-id answer for a Free reader with a parsed resume (77fa40cc 50 against 61.57, a7a1c3e6 68.07 against
// 76.85), and the two score revisions differed in the description value. This pins the read where the number is printed.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  answers: null as any,
  descReads: 0,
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
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v]), b);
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

vi.mock("@/lib/jobs/displayScore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jobs/displayScore")>();
  // A guest has no reader to load answers for, so the real function answers null for a null user id. Mirroring that
  // keeps the guest case honest instead of handing a guest a resume the route would never have.
  return { ...actual, loadDisplayScoreAnswers: async (_db: unknown, userId: string | null) => (userId ? state.answers : null) };
});

// The posting text lives in job_descriptions. Counting the reads is the point: the payload masks the description for a
// non-Pro reader, so the only observable difference is whether the route asked for the text at all.
vi.mock("@/lib/jobs/descriptionRead", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jobs/descriptionRead")>();
  return {
    ...actual,
    // Row 334 moved the reader here and changed what it answers: a record per id, not a bare string. The fake keeps
    // counting the reads, which is the only observable difference for a masked payload, and states the read as
    // `stored` so the route resolves the same text it always did.
    readStoredDescriptions: async (_db: unknown, ids: string[]) => {
      state.descReads += 1;
      const map = new Map<string, { state: "stored"; text: string }>();
      ids.forEach((id) => map.set(id, { state: "stored" as const, text: `posting text for ${id}` }));
      return map;
    },
  };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const JOB_ID = "44444444-4444-4444-8444-444444444444";
const ROW = {
  id: JOB_ID, title: "Senior Engineer", company: "Acme Corp", location: "Bengaluru, India", category: "engineering",
  remote: false, remote_scope: null, remote_eligibility: null, country_code: "IN", country: "India",
  job_type: "full-time", verified: true, posted_at: "2026-12-01T00:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z",
  first_seen_at: "2026-12-01T00:00:00.000Z", salary_min: 120000, salary_max: 150000, currency: "INR",
  salary_period: "year", salary_text: "INR 12L", top_keywords: [], company_id: "co_1", status: "active",
  is_active: true, description: "", skills: ["react"], apply_url: "https://acme.invalid/apply",
  companies: { name: "Acme Corp", logo_url: null, domain: "acme.invalid" },
};

const RESUME_ANSWERS = {
  roles: ["engineer"], experienceLevel: null, remotePreference: null, locations: [],
  employmentTypes: [], categories: [], minSalary: null, salaryCurrency: null, country: null, countryCode: null,
  resumeProfile: { jobTitles: ["software engineer"], skills: ["react"], preferredRoles: [] },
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
  state.descReads = 0;
  state.answers = null;
  state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
  state.tables = { jobs: [{ ...ROW }], jobs_public: [{ ...ROW }], subscriptions: [] };
});

const feed = (auth: boolean) =>
  new Request("http://localhost/api/jobs/search?pageSize=2", auth ? { headers: { Authorization: "Bearer tok-free" } } : undefined);

describe("the feed scores over the posting text whenever it prints a number", () => {
  it("reads the posting text for a signed-in reader with a parsed resume", async () => {
    state.answers = RESUME_ANSWERS;
    await search(feed(true));
    expect(state.descReads).toBe(1);
  });

  it("skips it for a signed-in reader with no resume signals, whose card prints nothing", async () => {
    state.answers = null;
    await search(feed(true));
    expect(state.descReads).toBe(0);
  });

  it("skips it for a guest", async () => {
    state.answers = RESUME_ANSWERS;
    await search(feed(false));
    expect(state.descReads).toBe(0);
  });
});
