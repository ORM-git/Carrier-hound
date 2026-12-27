import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { remapMatchScore } from "@/lib/matcher/scoring";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

// Rows 5/9/10: the netlify jobs-search function and the client service fallback must give guest/Free
// title-only keywords (stored top_keywords derive from the locked description) and no numeric score.
// Same in-memory Supabase fake shape as paidGatingMatrix (#786); synthetic data only.

const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  sessionToken: null as string | null,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    let range: [number, number] | null = null;
    let head = false;
    let write = false;
    const run = () => {
      if (write) return { data: [], error: null, count: 0 };
      let rows = (db.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      const count = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      return { data: head ? null : rows.map((r) => structuredClone(r)), error: null, count };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (res: any, rej: any) => Promise.resolve().then(run).then(res, rej);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        if (p === "select") return (_c?: string, o?: { head?: boolean }) => { head = Boolean(o?.head); return b; };
        if (p === "insert" || p === "update" || p === "upsert" || p === "delete") return () => { write = true; return b; };
        if (p === "eq") return (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; };
        if (p === "in") return (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return b; };
        if (p === "or") return (e: string) => { preds.push((r) => matchesPostgrestOr(e, r)); return b; };
        if (p === "range") return (f: number, t: number) => { range = [f, t]; return b; };
        return () => b;
      },
    });
    return b;
  }
  const client = {
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
    auth: {
      getUser: async (token?: string) => {
        const user = db.users[token || ""];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
      getSession: async () => ({ data: { session: db.sessionToken ? { access_token: db.sessionToken } : null }, error: null }),
    },
  };
  return { createClient: () => client, __client: client };
});
// The ranker, stubbed: it scores the ranked row (raw 100) and leaves the other one unscored, which is the state the
// fallback used to paper over with a re-score of the masked row.
vi.mock("@/lib/jobs/recommendations", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    rankJobsByRecommendation: (rows: any[]) =>
      rows.map((r: any) => (r.id === "22222222-2222-4222-8222-222222222222"
        ? { ...r, matchScore: undefined, _matchScore: 100 }
        : { ...r, matchScore: undefined, _matchScore: undefined })),
  };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

// Lives only in the locked description and the stored keywords derived from it, never in a title.
const SENTINEL = "desckwsentinelqx";
const ID = "11111111-1111-4111-8111-111111111111";
const iso = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
const job = {
  id: ID, title: "Backend Engineer", company: "Zqxv Holdings", company_id: "co-1", location: "Remote (Worldwide)",
  remote: true, is_remote: true, remote_scope: "worldwide", job_type: "full-time", category: "engineering",
  country_code: "US", verified: true, source_type: "greenhouse", status: "active", is_active: true,
  role_category: "backend", top_keywords: ["backend", SENTINEL], posted_at: iso(1), created_at: iso(1), first_seen_at: iso(1),
  description: `Build ${SENTINEL} services.`, skills: ["Node.js"], apply_url: "https://apply.example/1",
  companies: { name: "Zqxv Holdings", logo_url: null, domain: null, canonical_domain: null, category: null },
};
const viewRow = { ...job, company: "Verified Employer", description: null, skills: [], apply_url: null, companies: undefined, company_id: undefined };
const prefs = { roles: ["Backend Engineer"], experienceLevel: "mid", remotePreference: "any", locations: [], employmentTypes: [], categories: ["engineering"] } as any;

beforeAll(async () => {
  // The service and the pro route share the mocked client; the pro unlock is routed through the real handler.
  await Promise.all([import("@/lib/jobs/service"), import("@/app/api/jobs/pro/route")]);
}, 60000);

beforeEach(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
    SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  db.users = {
    "tok-free": { id: "free-1", email: "f@example.com", user_metadata: { is_pro: true } },
    "tok-pro": { id: "pro-1", email: "p@example.com", user_metadata: {} },
  };
  db.sessionToken = null;
  db.tables = {
    jobs: [structuredClone(job)],
    jobs_public: [structuredClone(viewRow)],
    subscriptions: [{ user_id: "pro-1", status: "active", plan_id: "monthly", current_period_end: new Date(Date.now() + 864e6).toISOString(), grace_period_end: null, created_at: iso(24) }],
    user_preferences: [],
    job_descriptions: [],
  };
  // service.ts reaches for this global in tests; it is the mocked client, not a real one.
  (globalThis as any).__mockSupabaseClient = ((await import("@supabase/supabase-js")) as any).__client;
  // Route the service's /api/jobs/pro unlock to the real handler, so server entitlement decides.
  const pro = await import("@/app/api/jobs/pro/route");
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname !== "/api/jobs/pro") throw new Error(`unexpected fetch ${url.pathname}`);
    const r = new Request(url, init);
    return (init.method || "GET").toUpperCase() === "POST" ? pro.POST(r) : pro.GET(r);
  });
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.unstubAllGlobals();
});


// A Free card's score is the ranker's number for that row, or nothing. It used to fall back to re-scoring the row
// after stripping its description, skills and salary - a number about the masking, not about the job (owner, 13 Dec:
// five cards out of six read exactly 50%). This pins the replacement, and fails if the re-score is ever put back:
// a row the ranker did not score must show nothing, even when the saved preferences would score it.

const RANKED = "22222222-2222-4222-8222-222222222222";
const UNSCORED = "33333333-3333-4333-8333-333333333333";
const RAW = 100;

beforeEach(() => {
  db.tables = {
    jobs: [
      { ...structuredClone(job), id: RANKED, matchScore: RAW },
      { ...structuredClone(job), id: UNSCORED },
    ],
    jobs_public: [
      { ...structuredClone(viewRow), id: RANKED, matchScore: RAW },
      { ...structuredClone(viewRow), id: UNSCORED },
    ],
    subscriptions: [],
    user_preferences: [{
      user_id: "free-1", roles: ["Backend Engineer"], experience_level: "mid", remote_preference: "any",
      locations: [], employment_types: ["full-time"], categories: ["engineering"], preferred_skills: ["Node.js"],
    }],
    job_descriptions: [],
  };
});

describe("a Free card's score comes from the ranker", () => {
  it("carries the ranker's number for a row it scored, unchanged", async () => {
    db.sessionToken = "tok-free";
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ pageSize: 10, sortBy: "match", preferences: prefs });
    const row = res.jobs.find((j) => j.id === RANKED)!;
    expect(row.matchScore).toBe(remapMatchScore(RAW));
  });

  it("shows nothing for a row the ranker did not score, instead of re-scoring the masked row", async () => {
    db.sessionToken = "tok-free";
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ pageSize: 10, sortBy: "match", preferences: prefs });
    const row = res.jobs.find((j) => j.id === UNSCORED)!;
    // The old code scored this row with its description, skills and salary stripped and printed that number here.
    expect(row.matchScore).toBeNull();
  });
});
