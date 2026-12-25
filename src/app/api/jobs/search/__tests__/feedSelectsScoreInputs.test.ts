// The card's number and the detail's number are the same number, and that only holds if both reads hand the score the
// same inputs.
//
// Measured on build c415ad595fc4, signed in as a Free reader with a parsed resume: 13 of 50 jobs disagreed between
// GET /api/jobs/search?pageSize=50 and GET /api/jobs/search?ids=<same ids> in the same minute (77fa40cc: feed 50,
// by-id 61.57; c919994d: 35 vs 61.24; 273f2eaf: 74.39 vs 57.92), and the matchBreakdown was identical on both paths
// for the mismatched rows. The tiles matched because the breakdown still strips paid inputs; the number did not,
// because the score reads the posting's skills (src/lib/jobs/displayScore.ts: "the paywall is the skills list, not the
// arithmetic") and the feed's list select did not ask for them unless a skill exclusion happened to need them.
//
// These two cases pin the condition rather than the outcome: a reader whose card prints a number gets a read that
// asks for skills, and a reader with no resume gets the lean read it had before.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  selects: [] as string[],
  answers: null as any,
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
          return (cols: string) => { state.selects.push(String(cols)); return b; };
        }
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
  return { ...actual, loadDisplayScoreAnswers: async () => state.answers };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const RESUME_ANSWERS = {
  roles: ["engineer"], experienceLevel: null, remotePreference: null, locations: [],
  employmentTypes: [], categories: [], minSalary: null, salaryCurrency: null,
  country: null, countryCode: null,
  resumeProfile: { skills: ["react", "typescript"], jobTitles: ["software engineer"], preferredRoles: [] },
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
  state.selects = [];
  state.answers = null;
  state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
  state.tables = { jobs: [], jobs_public: [], subscriptions: [] };
});

const feed = () => new Request("http://localhost/api/jobs/search?pageSize=2", { headers: { Authorization: "Bearer tok-free" } });

describe("the feed read asks for the inputs the displayed score reads", () => {
  it("selects skills when the reader has a parsed resume, so the card cannot score over less than the detail does", async () => {
    state.answers = RESUME_ANSWERS;
    await search(feed());
    const listSelects = state.selects.filter((s) => s.includes("id, title"));
    expect(listSelects.length).toBeGreaterThan(0);
    expect(listSelects.some((s) => /(^|, )skills(,|$)/.test(s))).toBe(true);
  });

  it("leaves a reader with no resume on the lean read it had before", async () => {
    state.answers = null;
    await search(feed());
    const listSelects = state.selects.filter((s) => s.includes("id, title"));
    expect(listSelects.length).toBeGreaterThan(0);
    expect(listSelects.some((s) => /(^|, )skills(,|$)/.test(s))).toBe(false);
  });

  /* 25 Dec 2026: the view gained experience_years_min / experience_years_max and no Free-path statement asked for
     them, so every Free card printed the fallback "0+ years" for a row that states 5. The card renderer already reads
     this pair first (jobFacts.experienceFact); it was being handed rows that did not carry it. This pins the read, not
     the render - cardExperienceFact pins what the renderer does with the values once it has them. */
  it("asks for the populated years pair on the Free list select", async () => {
    await search(feed());
    const listSelects = state.selects.filter((s) => s.includes("id, title"));
    expect(listSelects.length).toBeGreaterThan(0);
    for (const s of listSelects) {
      expect(s, s).toContain("experience_years_min");
      expect(s, s).toContain("experience_years_max");
    }
  });

  /* The constant itself, not only the statement a cell happens to capture: the client service issues this list from
     three places (the feed, the by-id read and the category read), and a cell that only watched the route's select
     would let a sixth reader slip past. */
  it("the shared Free list constant carries the pair", async () => {
    const { PUBLIC_SELECT_COLUMNS } = await import("@/lib/jobs/service");
    expect(PUBLIC_SELECT_COLUMNS).toContain("experience_years_min");
    expect(PUBLIC_SELECT_COLUMNS).toContain("experience_years_max");
  });

  // The score needs resume signals, not the existence of a resume row: sharedRawScore returns null for a profile with
  // no job titles, skills or preferred roles, so such a reader prints nothing and must not pay for the column either.
  // A resume file that uploaded but was never parsed into signals is exactly that reader.
  it("keeps the lean read for a resume row that carries no usable signals", async () => {
    state.answers = { ...RESUME_ANSWERS, resumeProfile: { jobTitles: [], skills: [], preferredRoles: [] } };
    await search(feed());
    const listSelects = state.selects.filter((s) => s.includes("id, title"));
    expect(listSelects.length).toBeGreaterThan(0);
    expect(listSelects.some((s) => /(^|, )skills(,|$)/.test(s))).toBe(false);
  });
});
