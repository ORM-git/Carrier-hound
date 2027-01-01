/**
 * Paid-gating regression matrix (checklist #47). Test-only: asserts the CURRENT contract, changes nothing.
 *
 * Contract (src/lib/jobs/service.ts getLiveJobs doc): for non-Pro viewers the gated fields are exactly
 * company, apply_url, description, skills. Salary is shown to every signed-in user (owner, 24 Nov)
 * and stays masked for guests. Paid score inputs (PAID_SCORE_INPUT_COLUMNS in
 * src/lib/matcher/scoring.ts) never enter an unpaid scoreRevision; displayScore strips them for unpaid
 * viewers. Pro is the positive control on every surface.
 *
 * Method: every gated column carries a unique SENTINEL value (incl. the companies(name) join), and every
 * non-Pro response body is deep-scanned for those sentinels, so a leak under ANY field name fails.
 * Synthetic fixtures + in-memory Supabase fake only: no DB, no network, no production data.
 * The fake `jobs_public` table mirrors the real view's SHAPE (supabase/schema.generated.sql: gated columns are
 * masked constants there), `jobs` holds full rows.
 *
 * SURFACE INVENTORY (add every new route that returns job or score data here and to SURFACES below):
 *   Next routes (src/app/api/jobs/*)
 *     S1  GET  /api/jobs/search              list: guest, Free, Pro; also no-service-key fallback
 *     S2  GET  /api/jobs/search?id=          job detail: guest, Free, Pro
 *     S3  GET  /api/jobs/recommended         recommended/related feed: guest, Free, Pro (+ Pro hydration);
 *                                            also anon no-service-key branch (jobs_public)
 *     S4  GET  /api/jobs/pro?id=             Pro detail + same-company related jobs: guest 401, Free 403, Pro 200
 *     S5  POST /api/jobs/pro                 unlock flow (batch hydration): guest 401, Free 403, Pro 200
 *     S6  POST /api/jobs/top10               Top 10 matches: guest 401, Free 403, Pro 200
 *     S7  GET  /api/jobs/suggest             title suggestions: guest, Free
 *   Direct API routes that bypass the service layer (netlify/functions/*)
 *     S8  jobs-search handler                list + ?id detail: guest, Free, Pro
 *     S9  jobs-pro handler                   detail: guest 401, Free 403, Pro 200
 *     S10 jobs-top10 handler                 guest 401, Free 403
 *   Client service layer (src/lib/jobs/service.ts) fallback / cache-miss paths
 *     S11 getLiveJobs                        direct jobs_public fallback; client-claimed isPro with a Free
 *                                            session (unlock 403 must leave the masked rows untouched)
 *     S12 getLiveJobById                     isPro=false, and client-claimed isPro with a Free session
 *     S13 getAllActiveJobs                   cached full-corpus loader
 *     S14 getTopRankedJobsForCandidate       isPro=false short-circuit; client-claimed isPro, Free session
 *   Score inputs
 *     S15 scoreRevision / matchScore         unpaid values identical across paid-input variants; Pro differs
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  sessionToken: null as string | null,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    let head = false;
    let write = false;
    const orders: Array<{ col: string; asc: boolean }> = [];
    const run = () => {
      if (write) return { data: [], error: null, count: 0 };
      let rows = (db.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      for (const o of [...orders].reverse()) {
        rows = [...rows].sort((a, b) => (a[o.col] === b[o.col] ? 0 : (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1)));
      }
      const count = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (limit != null) rows = rows.slice(0, limit);
      return { data: head ? null : rows.map((r) => structuredClone(r)), error: null, count };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (res: any, rej: any) => Promise.resolve().then(run).then(res, rej);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        if (p === "select") return (_c?: string, o?: { head?: boolean }) => { head = Boolean(o?.head); return b; };
        if (p === "insert" || p === "update" || p === "upsert" || p === "delete") return () => { write = true; return b; };
        if (p === "eq") return (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; };
        if (p === "neq") return (c: string, v: unknown) => { preds.push((r) => r[c] !== v); return b; };
        if (p === "in") return (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return b; };
        if (p === "or") return (e: string) => { preds.push((r) => matchesPostgrestOr(e, r)); return b; };
        if (p === "order") return (col: string, o?: { ascending?: boolean }) => { orders.push({ col, asc: o?.ascending !== false }); return b; };
        if (p === "range") return (f: number, t: number) => { range = [f, t]; return b; };
        if (p === "limit") return (n: number) => { limit = n; return b; };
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
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
// Ban state is not under test here; entitlement is the REAL getServerEntitlement over the fake subscriptions table.
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

// ---- Sentinels: unique values that must never appear in a non-Pro payload --------------------------------
const S = {
  company: "Zqxv Sentinel Holdings",
  salaryText: "SALARY-SENTINEL-TEXT",
  salaryMin: 987654,
  salaryMax: 987659,
  applyUrl: "https://apply-sentinel.example/apply/1",
  description: "DESC-SENTINEL Build distributed Node.js PostgreSQL desckwsentinelqx services.",
  skill: "SkillSentinelQx",
  // Lives only in the locked description and the stored top_keywords derived from it, never in a title.
  descKeyword: "desckwsentinelqx",
};
const SENTINEL_STRINGS = [S.company, S.salaryText, "apply-sentinel.example", "DESC-SENTINEL", S.skill, S.descKeyword];
const SENTINEL_NUMBERS = [S.salaryMin, S.salaryMax];

const ID = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
// A second requisition for ID's own role: same employer, same title. The page folds it into the card ID already
// opens, so it must NOT spend one of the five open rows (main, 19 Dec - the distinct-role rule, kept pinned here and
// not only in the count).
const ID3 = "33333333-3333-4333-8333-333333333333";
const NOW = Date.now();
const iso = (h: number) => new Date(NOW - h * 3600e3).toISOString();

const fullRow = (id: string, hoursAgo: number, paid: Partial<Record<string, unknown>> = {}) => ({
  id, title: "Backend Engineer", company: S.company, company_id: "co-sentinel", company_slug: "zqxv-sentinel",
  location: "Remote (Worldwide)", remote: true, is_remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide",
  job_type: "full-time", category: "engineering", country: "United States", country_code: "US", seniority: "mid",
  verified: true, source_type: "greenhouse", status: "active", is_active: true, role_category: "backend",
  top_keywords: ["backend", S.descKeyword], posted_at: iso(hoursAgo), created_at: iso(hoursAgo), first_seen_at: iso(hoursAgo),
  discovered_at: iso(hoursAgo), last_seen_at: iso(0), logo_url: null,
  salary_text: S.salaryText, salary_min: S.salaryMin, salary_max: S.salaryMax, currency: "USD", salary_period: "year",
  apply_url: S.applyUrl, description: S.description, skills: [S.skill, "Node.js"],
  companies: { name: S.company, logo_url: null, domain: null, canonical_domain: null, category: null },
  ...paid,
});

// The roles the fixture seeds: two employers for one title, plus a duplicate of the first. A masked row in a body
// carries no company_id, so the expected open count is read from here rather than from what came back.
const SEEDED_ROLES = new Set([`co-sentinel|backend engineer`, `co-sentinel-2|backend engineer`]);

// Mirrors the jobs_public view: gated columns are constants, no salary_min/max/currency, no company join.
const VIEW_COLUMNS = ["id", "title", "location", "remote", "remote_scope", "remote_eligibility", "job_type", "category", "country",
  "country_code", "seniority", "verified", "source_type", "first_seen_at", "last_seen_at", "discovered_at", "posted_at", "created_at",
  "status", "is_active", "role_category", "top_keywords", "is_remote"];
const viewRow = (r: Record<string, any>) => ({
  ...Object.fromEntries(VIEW_COLUMNS.map((c) => [c, r[c]])),
  // The view itself still substitutes its own literal for a masked company (main's call, 1 Jan 2027: the view is
  // not part of this change). What a reader sees is the route's label, so the fake carries that.
  company: "Company hidden", salary_text: null, description: null, apply_url: null, skills: [],
});

const sub = (user_id: string) => ({
  user_id, status: "active", plan_id: "monthly", current_period_end: new Date(NOW + 10 * 864e5).toISOString(),
  grace_period_end: null, created_at: iso(24),
});

// Two positional parameters, and the second is the one most callers want: `seed({}, { scoredPro: true })`. Four cells
// were written `seed({ scoredPro: true })` (26 Dec), which passed the object as the paid row overrides and left `opts`
// empty - so `scoredPro` was never true, no resume was ever seeded, and those four cells were quietly measuring the
// unscored shape while their comments described a scored reader. The parity cell in S6 is the one that finally failed
// on it. If this signature ever grows a third parameter, make it an object before adding a fourth.
function seed(paid: Partial<Record<string, unknown>> = {}, opts: { scoredPro?: boolean } = {}) {
  // A scored Pro reader needs the Step 2 door open, or the route never reads the resume and the fixture measures the
  // unscored shape while its caller describes a scored reader (26 Dec 2026). Set here, at the fixture that claims it,
  // rather than in each cell: three cells assert a number and all three failed on the head that removed the body
  // fallback, because none of them had opened the door. `afterEach` deletes it.
  if (opts.scoredPro) process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
  // Two roles and one duplicate of the first (main, 19 Dec). Both rows used to share one title and one company_id,
  // which is one role: under the distinct-role rule that page correctly carries ONE open card, so the old pin of two
  // no longer described the rule. Two roles keep min(5, roles) meaningful, and the duplicate keeps the fold pinned.
  const jobs = [
    fullRow(ID, 1, paid),
    // Same title, a different employer: a second role the reader's own preferences still admit, so the personalized
    // pool keeps both rows and the role rule - not the relevance filter - is what the open count reflects.
    fullRow(ID2, 2, { company_id: "co-sentinel-2", company_slug: "zqxv-sentinel-2", ...paid }),
    fullRow(ID3, 3, paid),
  ];
  db.tables = {
    jobs,
    jobs_public: jobs.map(viewRow),
    subscriptions: [sub("pro-1")],
    user_preferences: [{ user_id: "free-1", roles: ["Backend Engineer"], experience_level: "mid", remote_preference: "any", locations: [], employment_types: [], categories: ["engineering"] }],
    job_descriptions: [],
    // 21 Dec 2026 (#3068): the number is the parsed resume against the job, so a reader with no parsed profile has no
    // number and, under the rule this PR enforces, no revision either. The default fixture has no resume for anyone,
    // which is right for the masking cells and fatal for a control whose whole job is to watch a revision move: it
    // needs a reader who can be scored. Opt-in, so the cells that assert the unscored shape keep the unscored fixture.
    ...(opts.scoredPro ? {
      onboarding_resume_profiles: [{
        user_id: "pro-1", parse_status: "parsed", source_storage_path: "resumes/pro-1.pdf",
        profile: { jobTitles: ["Backend Engineer"], skills: ["Node.js"], preferredRoles: ["Backend Engineer"], education: [], yearsOfExperience: 4, location: null },
      }],
      onboarding_resume_uploads: [{ user_id: "pro-1", storage_path: "resumes/pro-1.pdf" }],
    } : {}),
  };
}

// ---- Leak detection -------------------------------------------------------------------------------------
function findLeaks(body: unknown): string[] {
  const leaks: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") {
      for (const s of SENTINEL_STRINGS) if (v.toLowerCase().includes(s.toLowerCase())) leaks.push(`${path} = ${JSON.stringify(v)}`);
    } else if (typeof v === "number") {
      if (SENTINEL_NUMBERS.includes(v)) leaks.push(`${path} = ${v}`);
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${path}[${i}]`));
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    }
  };
  walk(body, "$");
  return leaks;
}
const expectNoLeak = (surface: string, body: unknown) => expect(findLeaks(body), `${surface} leaked gated data`).toEqual([]);
const expectProUnlocked = (surface: string, body: unknown) => {
  const text = JSON.stringify(body);
  expect(text, `${surface} Pro positive control: company`).toContain(S.company);
  expect(text, `${surface} Pro positive control: apply_url`).toContain(S.applyUrl);
  // Detector self-check: the same scanner that passes non-Pro bodies must flag this one.
  expect(findLeaks(body).length, `${surface} leak detector did not fire on a Pro body`).toBeGreaterThan(0);
};
/** The fixture's salary range as formatSalary renders it ("$987,654 - $987,659 /yr"). */
const FORMATTED_FIXTURE_SALARY = /987,?654/;
/** Masked-list field contract for guests (and any anonymous-equivalent response). */
const expectMaskedJob = (job: any) => {
  expect(job.company).toBe("Company hidden");
  expect(job.salary || "").toBe("");
  expect(job.applyUrl || "").toBe("");
  expect(job.description || "").toBe("");
  expect(job.skills || []).toEqual([]);
  expect(JSON.stringify(job), "guest payload carries no salary value").not.toMatch(FORMATTED_FIXTURE_SALARY);
};
/** Signed-in Free contract (owner, 24 Nov): salary visible; company/applyUrl/description/skills stay masked. */
const expectFreeJob = (job: any) => {
  expect(job.company).toBe("Company hidden");
  expect(job.applyUrl || "").toBe("");
  expect(job.description || "").toBe("");
  expect(job.skills || []).toEqual([]);
  expect(String(job.salary || ""), "signed-in Free sees the job's salary").toMatch(FORMATTED_FIXTURE_SALARY);
};

// ---- Request helpers ------------------------------------------------------------------------------------
const TOKENS = { guest: undefined, free: "tok-free", pro: "tok-pro" } as const;
type Tier = keyof typeof TOKENS;
const req = (url: string, token?: string, init: RequestInit = {}) =>
  new Request(`http://localhost${url}`, { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers || {}) } });
const post = (url: string, token: string | undefined, body: unknown) =>
  req(url, token, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const netlifyEvent = (token: string | undefined, query: Record<string, string> = {}, method = "GET", body?: unknown) => ({
  httpMethod: method,
  headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "x-forwarded-for": `10.0.0.${Math.floor(Math.random() * 250)}` },
  queryStringParameters: query,
  body: body ? JSON.stringify(body) : null,
});
const candidate = {
  name: "Test Person", email: "t@example.com", phone: "", location: "", headline: "Backend Engineer", summary: "",
  skills: ["Node.js", "PostgreSQL"], experience: [], education: [], certifications: [],
  confirmedAt: iso(48), updatedAt: iso(48),
};

const baseEnv = {
  NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
  SUPABASE_URL: "https://fake.supabase.co",
  COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
  NEXT_PUBLIC_BILLING_ENABLED: "true",
  __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
};

let client: any;
beforeAll(async () => {
  client = ((await import("@supabase/supabase-js")) as any).__client;
  // Warm the module graph once so the first test is not charged the cold transform time.
  await Promise.all([import("@/app/api/jobs/search/route"), import("@/app/api/jobs/recommended/route"), import("@/lib/jobs/service")]);
}, 60000);

beforeEach(() => {
  Object.assign(process.env, baseEnv, { SUPABASE_SERVICE_ROLE_KEY: "service-role-fake" });
  db.users = {
    "tok-free": { id: "free-1", email: "free@example.com", user_metadata: { is_pro: true } }, // client-editable claim must not unlock
    "tok-pro": { id: "pro-1", email: "pro@example.com", user_metadata: {} },
  };
  db.sessionToken = null;
  seed();
  (globalThis as any).__mockSupabaseClient = client;
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
  vi.unstubAllGlobals();
  vi.resetModules();
});

// ---- S1-S7 Next routes ------------------------------------------------------------------------------------
describe("S1 GET /api/jobs/search (list)", () => {
  it("guest: masked incl. salary, no sentinel anywhere", async () => {
    const { GET } = await import("@/app/api/jobs/search/route");
    const body = await (await GET(req("/api/jobs/search?limit=10", TOKENS.guest))).json();
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.isPro).toBe(false);
    body.jobs.forEach(expectMaskedJob);
    expectNoLeak("S1 guest", body);
  });

  it("free: salary visible, other paid fields masked, no sentinel anywhere", async () => {
    const { GET } = await import("@/app/api/jobs/search/route");
    const body = await (await GET(req("/api/jobs/search?limit=10", TOKENS.free))).json();
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.isPro).toBe(false);
    // Owner, 19 Dec: page 1 of any Free body carries its first five rows open, and the open row is the one place an
    // employer identity may appear. The masked contract below runs over every other row, and the detector still
    // scans all of them - the open rows are excluded from the scan, not from the assertions about what masking means.
    const open = body.jobs.filter((j: any) => j.comp_masked === false);
    // Five open rows are five open ROLES: a second requisition for a role already open is folded into that card and
    // must not be opened again (main, 19 Dec). The role count comes from the seeded rows, not the body: the payload
    // ships no company_id, so the body cannot say which role a row belongs to.
    expect(open.length, "one open row per role, five at most, on page 1").toBe(Math.min(5, SEEDED_ROLES.size));
    expect(body.jobs.filter((j: any) => j.id === ID3).every((j: any) => j.comp_masked !== false), "the duplicate role stays masked").toBe(true);
    for (const j of open) expect(j.company).not.toBe("Company hidden");
    const masked = body.jobs.filter((j: any) => j.comp_masked !== false);
    masked.forEach(expectFreeJob);
    expectNoLeak("S1 free, every row but the open cards", { ...body, jobs: masked });
  });

  it("no-service-key fallback (Pro token): still masked", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const { GET } = await import("@/app/api/jobs/search/route");
    const body = await (await GET(req("/api/jobs/search?limit=10", TOKENS.pro))).json();
    body.jobs.forEach(expectMaskedJob);
    expectNoLeak("S1 no-service-key", body);
  });

  it("Pro positive control: unlocked", async () => {
    const { GET } = await import("@/app/api/jobs/search/route");
    const body = await (await GET(req("/api/jobs/search?limit=10", TOKENS.pro))).json();
    expect(body.isPro).toBe(true);
    expectProUnlocked("S1 pro", body);
  });
});

describe("S2 GET /api/jobs/search?id= (detail)", () => {
  it("guest: masked incl. salary, no sentinel anywhere", async () => {
    const { GET } = await import("@/app/api/jobs/search/route");
    const body = await (await GET(req(`/api/jobs/search?id=${ID}`, TOKENS.guest))).json();
    expect(body.jobs.map((j: any) => j.id)).toEqual([ID]);
    body.jobs.forEach(expectMaskedJob);
    expectNoLeak("S2 guest", body);
  });

  it("free: salary visible, other paid fields masked, no sentinel anywhere", async () => {
    const { GET } = await import("@/app/api/jobs/search/route");
    const body = await (await GET(req(`/api/jobs/search?id=${ID}`, TOKENS.free))).json();
    expect(body.jobs.map((j: any) => j.id)).toEqual([ID]);
    body.jobs.forEach(expectFreeJob);
    expectNoLeak("S2 free", body);
  });

  it("Pro positive control: unlocked", async () => {
    const { GET } = await import("@/app/api/jobs/search/route");
    expectProUnlocked("S2 pro", await (await GET(req(`/api/jobs/search?id=${ID}`, TOKENS.pro))).json());
  });
});

describe("S3 GET /api/jobs/recommended", () => {
  it("guest: masked incl. salary, no sentinel anywhere", async () => {
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const body = await (await GET(req("/api/jobs/recommended?pageSize=10", TOKENS.guest))).json();
    expect(body.jobs.length).toBeGreaterThan(0);
    body.jobs.forEach(expectMaskedJob);
    expectNoLeak("S3 guest", body);
  });

  it("free: salary visible, other paid fields masked, no sentinel anywhere", async () => {
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const body = await (await GET(req("/api/jobs/recommended?pageSize=10", TOKENS.free))).json();
    expect(body.jobs.length).toBeGreaterThan(0);
    // Owner, 19 Dec: a signed-in Free reader's page 1 carries its first five rows open, not one. The masked contract
    // is asserted on every other row, and the open rows are asserted to be at most five and to be the opened ones.
    const open = body.jobs.filter((j: any) => j.comp_masked === false);
    // Same rule on the recommended path: five open ROLES, and a duplicate of an open role is not opened again.
    expect(open.length, "one open card per role, five at most, on page 1").toBe(Math.min(5, SEEDED_ROLES.size));
    expect(body.jobs.filter((j: any) => j.id === ID3).every((j: any) => j.comp_masked !== false), "the duplicate role stays masked").toBe(true);
    for (const j of open) expect(j.company).not.toBe("Company hidden");
    const masked = body.jobs.filter((j: any) => j.comp_masked !== false);
    expect(masked.length).toBe(body.jobs.length - open.length);
    masked.forEach(expectFreeJob);
    expectNoLeak("S3 free, every row but the open card", { ...body, jobs: masked });
  });

  it("anon no-service-key branch (jobs_public): masked", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const body = await (await GET(req("/api/jobs/recommended?pageSize=10"))).json();
    expect(body.jobs.length).toBeGreaterThan(0);
    expectNoLeak("S3 anon", body);
  });

  it("Pro positive control: unlocked via hydration", async () => {
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const body = await (await GET(req("/api/jobs/recommended?pageSize=10", TOKENS.pro))).json();
    expect(body.isPro).toBe(true);
    expectProUnlocked("S3 pro", body);
  });
});

describe("S4 GET /api/jobs/pro?id= (Pro detail + same-company related)", () => {
  it.each([["guest", 401], ["free", 403]] as Array<[Tier, number]>)("%s: %i and no sentinel in the error body", async (tier, status) => {
    const { GET } = await import("@/app/api/jobs/pro/route");
    const res = await GET(req(`/api/jobs/pro?id=${ID}`, TOKENS[tier]));
    expect(res.status).toBe(status);
    expectNoLeak(`S4 ${tier}`, await res.json());
  });

  it("Pro positive control: 200 unlocked", async () => {
    const { GET } = await import("@/app/api/jobs/pro/route");
    const res = await GET(req(`/api/jobs/pro?id=${ID}`, TOKENS.pro));
    expect(res.status).toBe(200);
    expectProUnlocked("S4 pro", await res.json());
  });
});

describe("S5 POST /api/jobs/pro (unlock flow)", () => {
  it.each([["guest", 401], ["free", 403]] as Array<[Tier, number]>)("%s: %i and no sentinel in the error body", async (tier, status) => {
    const { POST } = await import("@/app/api/jobs/pro/route");
    const res = await POST(post("/api/jobs/pro", TOKENS[tier], { ids: [ID, ID2] }));
    expect(res.status).toBe(status);
    expectNoLeak(`S5 ${tier}`, await res.json());
  });

  it("Pro positive control: 200 unlocked", async () => {
    const { POST } = await import("@/app/api/jobs/pro/route");
    const res = await POST(post("/api/jobs/pro", TOKENS.pro, { ids: [ID, ID2] }));
    expect(res.status).toBe(200);
    expectProUnlocked("S5 pro", await res.json());
  });
});

describe("S6 POST /api/jobs/top10", () => {
  it.each([["guest", 401], ["free", 403]] as Array<[Tier, number]>)("%s: %i and no sentinel in the error body", async (tier, status) => {
    const { POST } = await import("@/app/api/jobs/top10/route");
    const res = await POST(post("/api/jobs/top10", TOKENS[tier], { candidate, limit: 10 }));
    expect(res.status).toBe(status);
    expectNoLeak(`S6 ${tier}`, await res.json());
  });

  it("Pro positive control: 200 unlocked", async () => {
    const { POST } = await import("@/app/api/jobs/top10/route");
    const res = await POST(post("/api/jobs/top10", TOKENS.pro, { candidate, limit: 10 }));
    expect(res.status).toBe(200);
    expectProUnlocked("S6 pro", await res.json());
  });

  // A preferences row is not a profile (26 Dec 2026), and the reader it leaves unscored gets no number anywhere.
  //
  // The saved-profile change first gated on "the load returned something", which is every signed-in reader with a
  // preferences row - so a reader who had not uploaded a resume had every row scored at zero and dropped by the
  // `shared.score <= 0` gate, and the route answered 200 with no jobs at all. The owner's rule is that the feed still
  // shows matches, never an empty list. The first fix kept the page by scoring the REQUEST BODY, which was worse than
  // the empty page: a row printed 36 with a breakdown on a job the card and the Pro detail showed no number for at
  // all, because `sharedDisplayScore` and `sharedDisplayBreakdown` both answer null without a resume. Option (a), the
  // owner's call via main: no resume, no number - and the rows are still served.
  it("Pro with preferences and no resume: the rows are served with no number, not a body number", async () => {
    seed(); // no resume profile for anyone
    db.tables.user_preferences = [
      ...(db.tables.user_preferences || []),
      { user_id: "pro-1", roles: ["Backend Engineer"], experience_level: "mid", remote_preference: "any", locations: [], employment_types: [], categories: ["engineering"], onboarding_completed: true },
    ];
    const { POST } = await import("@/app/api/jobs/top10/route");
    const res = await POST(post("/api/jobs/top10", TOKENS.pro, { candidate, limit: 10 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length, "a reader with preferences and no resume still gets a page").toBeGreaterThan(0);
    expect(body.totalScored, "and nothing on that page claims to be scored").toBe(0);

    // The card's and the detail's own arithmetic for this reader, which is the answer top10 now has to match.
    const { loadDisplayScoreAnswers, sharedDisplayScore, sharedDisplayBreakdown } = await import("@/lib/jobs/displayScore");
    const answers = await loadDisplayScoreAnswers((globalThis as any).__mockSupabaseClient, "pro-1");
    expect(answers, "the reader's preferences still load").not.toBeNull();
    const seeded = new Map(db.tables.jobs.map((r: any) => [r.id, r]));
    for (const row of body.jobs) {
      expect(row.job.matchScore, `no number on ${row.job.id}, the same as the card and the detail`).toBeNull();
      expect(row.job.matchBreakdown, `and no parts on ${row.job.id}`).toBeNull();
      expect(row.job.scoreRevision, `and no revision for a number that does not exist on ${row.job.id}`).toBeNull();
      const fixtureRow = seeded.get(row.job.id);
      expect(sharedDisplayScore(fixtureRow as any, answers as any), "the card answers null for this reader").toBeNull();
      expect(sharedDisplayBreakdown(fixtureRow as any, answers as any, true, Date.now()), "and so does the detail's own arithmetic").toBeNull();
    }

    // And the detail DRIVEN, not only its arithmetic: the same reader, the same row, the same null from the surface a
    // reader actually opens. Three surfaces, one answer - which is the property this whole branch is about.
    const { GET: getDetail } = await import("@/app/api/jobs/pro/route");
    const detailRes = await getDetail(req(`/api/jobs/pro?id=${body.jobs[0].job.id}`, TOKENS.pro));
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(detail.job.matchScore, "the detail answers the same null for the same row").toBeNull();
  });

  // The candidate SOURCE, pinned (26 Dec 2026). The owner's call, via main: top10 scores the reader's SAVED profile,
  // the same answers the card and the Pro detail score - so one job cannot answer two numbers on two surfaces. The
  // body's candidate stays required and stays the relevance prefilter, and never scores a row: a reader who has saved
  // nothing gets no number at all (option (a) below), the same null the card and the detail answer.
  //
  // The fixture is built so the two answer sets MUST disagree, and the disagreement is asserted rather than assumed:
  // the saved profile matches the corpus rows' sentinel skill, the body candidate does not. Without that precondition
  // this cell would be green on either source whenever the two happened to score the same.
  it("Pro: the number is computed from the reader's saved profile, not the request body", async () => {
    // The saved resume is only read when the step-2 door is open (displayScore.ts:68, isOnboardingStep2EnabledServer).
    // Without this the fixture's profile is invisible to the loader, the route correctly falls back to the body, and
    // this cell would be asserting against an answer set the route never used.
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    seed({}, { scoredPro: true });
    db.tables.user_preferences = [
      ...(db.tables.user_preferences || []),
      { user_id: "pro-1", roles: ["Backend Engineer"], experience_level: "mid", remote_preference: "any", locations: [], employment_types: [], categories: ["engineering"], onboarding_completed: true },
    ];
    db.tables.onboarding_resume_profiles = [{
      user_id: "pro-1", parse_status: "parsed", source_storage_path: "resumes/pro-1.pdf",
      // Two skills, matching both of the corpus rows' two: the body candidate matches one of them, so the two answer
      // sets MUST score differently. One skill each was the first attempt, and both sets matched exactly one, so the
      // precondition below failed at `expected 0 to be greater than 0`.
      profile: { jobTitles: ["Backend Engineer"], skills: [S.skill, "Node.js"], preferredRoles: [], education: [], yearsOfExperience: 4, location: null },
    }];
    const { loadDisplayScoreAnswers } = await import("@/lib/jobs/displayScore");
    const { answersFromCandidate, scoreJobRecommendation } = await import("@/lib/jobs/recommendations");
    const { displaySumScore } = await import("@/lib/matcher/scoring");
    const stored = await loadDisplayScoreAnswers((globalThis as any).__mockSupabaseClient, "pro-1");
    expect(stored, "the fixture seeds a saved profile for the reader").not.toBeNull();
    const fromBody = answersFromCandidate(candidate as any, null);

    const { POST } = await import("@/app/api/jobs/top10/route");
    const res = await POST(post("/api/jobs/top10", TOKENS.pro, { candidate, limit: 10 }));
    expect(res.status).toBe(200);
    const rows = (await res.json()).jobs.map((r: any) => r.job);
    expect(rows.length).toBeGreaterThan(0);
    const seeded = new Map(db.tables.jobs.map((r: any) => [r.id, r]));
    let disagreed = 0;
    for (const job of rows) {
      const row = seeded.get(job.id);
      expect(row, `the served row is one this fixture seeded: ${job.id}`).toBeTruthy();
      const storedScore = displaySumScore(scoreJobRecommendation(row as any, stored as any, Date.now()).score);
      const bodyScore = displaySumScore(scoreJobRecommendation(row as any, fromBody as any, Date.now()).score);
      // Exact, not within one (26 Dec). The one-point slack was there because this comparison was measuring two readers:
      // the fixture's resume never reached the table, so `stored` carried no resume signals and this side scored a
      // different answer set than the route did. With a real resume seeded, both sides are the same answers and the
      // same scorer, and the only thing left between them is the clock - which this decays by the day, not the
      // millisecond.
      expect(job.matchScore, `the number is the saved profile's on ${job.id}`).toBe(storedScore);
      if (storedScore !== bodyScore) disagreed += 1;
    }
    expect(disagreed, "the fixture must score at least one row differently for the two sources").toBeGreaterThan(0);

    // The detail's own arithmetic - sharedRawScore then displaySumScore, which is exactly proScoreFields
    // (pro/route.ts:247) - applied to the SAME answers the route used. One input, one question: does top10 print the
    // number the detail prints for this job? The earlier version of this block loaded a SECOND answer set, with a
    // resume the route's own load did not have, and the 21-point gap it reported was two readers' numbers, not a
    // defect. That was the fifth distinct cause of a failure in this cell tonight, and every one was a real difference
    // between what the route computes and what the test computed.
    // The row the ROUTE scored, not the fixture row: the route hydrates the description out of job_descriptions
    // before scoring, and real corpus rows keep their text there with an empty description column.
    const { hydrateScoreInputRow, readStoredDescriptions, sharedRawScore } = await import("@/lib/jobs/descriptionRead").then(async (m) => ({
      ...m,
      ...(await import("@/lib/jobs/displayScore")),
    }));
    const storedById = await readStoredDescriptions((globalThis as any).__mockSupabaseClient, [rows[0].id]);
    const detailRow = { ...(seeded.get(rows[0].id) as any) };
    hydrateScoreInputRow(detailRow, storedById.get(String(detailRow.id)));
    const detailRaw = sharedRawScore(detailRow as any, stored as any, true, Date.now());
    expect(detailRaw, "the detail's arithmetic produces a number for this reader").not.toBeNull();
    expect(
      rows[0].matchScore,
      "top10 prints the detail's number for the same job and the same answers"
    ).toBe(displaySumScore(detailRaw as number));
  });

  // The sort key, pinned with a newer row that scores lower (26 Dec 2026). Until this fix every row floored to the same
  // value, so the list was ordered by its tie-break alone - recency - and a list called "Top 10 matches" was a recency
  // list. This seeds the older row with the stronger fit and the newer row weaker, and asserts the older one comes
  // first. HONESTLY: it cannot red on the pre-fix route - those two rows printed 36 and 35 before the fix too, and the
  // sort already used that value. It is a forward pin on the sort key, not a guard on the bug that shipped: that bug
  // needed ten rows whose raws all sat between 1 and 35, which no synthetic corpus here reproduces.
  it("Pro: the list is ordered by the number it prints, not by recency", async () => {
    seed({}, { scoredPro: true });
    // Each row needs its own employer: the route folds exact title|company|location and then title|company before it
    // sorts, so two variants of one employer collapse to one row and the cell would assert nothing.
    const employer = (name: string, id: string) => ({
      company: name, company_id: id, company_slug: id,
      companies: { name, logo_url: null, domain: null, canonical_domain: null, category: null },
    });
    const olderStronger = fullRow(ID, 72, employer("Higher Fit Co", "co-higher"));
    const newerWeaker = fullRow(ID2, 1, { ...employer("Lower Fit Co", "co-lower"), skills: [S.skill] });
    db.tables.jobs = [olderStronger, newerWeaker];
    db.tables.jobs_public = [olderStronger, newerWeaker].map(viewRow);

    const { POST } = await import("@/app/api/jobs/top10/route");
    const res = await POST(post("/api/jobs/top10", TOKENS.pro, { candidate, limit: 10 }));
    expect(res.status).toBe(200);
    const rows = (await res.json()).jobs.map((r: any) => r.job);
    const ids = rows.map((r: any) => r.id);
    expect(ids, "both rows survive the route's dedupe").toEqual(expect.arrayContaining([ID, ID2]));
    const older = rows.find((r: any) => r.id === ID).matchScore;
    const newer = rows.find((r: any) => r.id === ID2).matchScore;
    expect(older, "the older row carries the stronger fit").toBeGreaterThan(newer);
    expect(ids.indexOf(ID), "the higher-scoring older row comes first").toBeLessThan(ids.indexOf(ID2));
  });

  // The cell a grep could not be (26 Dec 2026). Until today the only guard on this route's number was a source check
  // that its text contained `withSharedScore(computeFitDiagnostics(...), displaySumScore(shared.score))` - which it
  // did, while serving ten rows on the floor at 35 next to breakdowns from a different scorer that could not
  // reconstruct the number (measured live on 3cb1d2abab1b: ten rows at 35, breakdowns spanning -15.83 to +24.67).
  // This drives the route and asks the served row the question the warden asked by hand: one number, its own parts,
  // and the provenance of both.
  it("Pro: one number, its own parts, and a revision on every row", async () => {
    seed({}, { scoredPro: true });
    const { POST } = await import("@/app/api/jobs/top10/route");
    const res = await POST(post("/api/jobs/top10", TOKENS.pro, { candidate, limit: 10 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBeGreaterThan(0);
    for (const row of body.jobs) {
      const job = row.job;
      // One number: the row and its diagnostics cannot disagree, because they are the same value.
      // The other half of the invariant (26 Dec 2026): a reader WITH a resume gets a number on every row. Its pair is
      // the no-resume cell below, which asserts null on every row - so a regression in either direction reds one of
      // the two, and neither can pass by the other's absence.
      expect(typeof job.matchScore, `matchScore on ${job.id}`).toBe("number");
      expect(row.diagnostics.score, `diagnostics.score is the same number on ${job.id}`).toBe(job.matchScore);
      // The parts come from the same call as the number, so they add up to it - or the number is the stated floor and
      // the parts carry the smaller measurement, which is what floorApplied says.
      expect(job.matchBreakdown, `matchBreakdown on ${job.id}`).not.toBeNull();
      const shares = job.matchBreakdown.shares;
      expect(shares, `shares on ${job.id}`).toBeTruthy();
      const sum = shares.skills + shares.experience + shares.seniority + shares.industry;
      // The floor rule, both ways round. displaySumScore prints ZERO_MATCH_DISPLAY (35) for a raw score below it - the
      // owner's own 14 Dec instruction - and the surface that prints it MUST mark it as a minimum, so nobody reads 35
      // as though the parts had added up to it. So: a number above its own parts is marked; a number equal to its
      // parts is not. Asserted as an equivalence rather than as "this fixture is floored", so it holds whichever rows
      // the corpus produces and cannot go stale when the fixture's scores move.
      if (job.matchScore > sum) {
        expect(job.matchBreakdown.floorApplied, `a floored number is marked as a minimum on ${job.id}`).toBe(true);
      } else {
        expect(job.matchBreakdown.floorApplied, `an unfloored number carries no floor mark on ${job.id}`).toBeFalsy();
        expect(sum, `the shares add up to the headline on ${job.id}`).toBe(job.matchScore);
      }
      // The second set of parts is gone. Two breakdowns on one row is how the number stopped being checkable.
      expect("breakdown" in row.diagnostics, `no second breakdown on ${job.id}`).toBe(false);
      // Provenance travels with the number, so a reader (or a cache) can tell what it was computed from.
      expect(typeof job.scoreRevision, `scoreRevision on ${job.id}`).toBe("string");
      expect(job.scoreRevision.length, `scoreRevision is not empty on ${job.id}`).toBeGreaterThan(0);
      // Always on the wire, even when nothing was read: a key that vanishes is indistinguishable from a field that was
      // never meant to exist, which is how a night went into asking whether the route carried it at all.
      expect("descriptionState" in job, `descriptionState is present on ${job.id}`).toBe(true);
    }
    // The order is by the number the row prints (26 Dec 2026). Until this fix every row floored to the same value, so
    // the sort key was a constant and a list called "Top 10 matches" was ordered by its tie-break alone - recency.
    // This asserts the key, not a particular order: the served numbers are non-increasing down the list. Ties still
    // fall back to recency on purpose (equal fit, newer posting first); the defect was that ties were the ONLY thing
    // deciding, and that is what this pins shut.
    const served = body.jobs.map((r: any) => r.job.matchScore);
    for (let i = 1; i < served.length; i++) {
      expect(served[i - 1], `the list is ordered by the number it prints at ${i}`).toBeGreaterThanOrEqual(served[i]);
    }
  });
});

describe("S7 GET /api/jobs/suggest", () => {
  it.each(["guest", "free"] as Tier[])("%s: no sentinel anywhere", async (tier) => {
    const { GET } = await import("@/app/api/jobs/suggest/route");
    const res = await GET(req("/api/jobs/suggest?q=back", TOKENS[tier]));
    expectNoLeak(`S7 ${tier}`, await res.json());
  });
});

// ---- S8-S10 direct netlify functions (bypass the service layer) --------------------------------------------
describe("S8 netlify jobs-search", () => {
  beforeEach(async () => {
    (await import("../../../netlify/functions/jobs-search"))._resetSearchRateLimitStore();
  });

  it("guest: list and detail masked incl. salary, no sentinel anywhere", async () => {
    const { handler } = await import("../../../netlify/functions/jobs-search");
    for (const query of [{ limit: "10" }, { id: ID }] as Array<Record<string, string>>) {
      const res = await handler(netlifyEvent(TOKENS.guest, query));
      const body = JSON.parse(res.body);
      expect(body.jobs.length, JSON.stringify(query)).toBeGreaterThan(0);
      body.jobs.forEach(expectMaskedJob);
      expectNoLeak(`S8 guest ${JSON.stringify(query)}`, body);
    }
  });

  it("free: list and detail show salary, other paid fields masked, no sentinel anywhere", async () => {
    const { handler } = await import("../../../netlify/functions/jobs-search");
    for (const query of [{ limit: "10" }, { id: ID }] as Array<Record<string, string>>) {
      const res = await handler(netlifyEvent(TOKENS.free, query));
      const body = JSON.parse(res.body);
      expect(body.jobs.length, JSON.stringify(query)).toBeGreaterThan(0);
      body.jobs.forEach(expectFreeJob);
      expectNoLeak(`S8 free ${JSON.stringify(query)}`, body);
    }
  });

  it("Pro positive control: list unlocked", async () => {
    const { handler } = await import("../../../netlify/functions/jobs-search");
    expectProUnlocked("S8 pro", JSON.parse((await handler(netlifyEvent(TOKENS.pro, { limit: "10" }))).body));
  });
});

describe("S9 netlify jobs-pro", () => {
  it.each([["guest", 401], ["free", 403]] as Array<[Tier, number]>)("%s: %i and no sentinel in the error body", async (tier, status) => {
    const { handler } = await import("../../../netlify/functions/jobs-pro");
    const res = await handler(netlifyEvent(TOKENS[tier], { id: ID }));
    expect(res.statusCode).toBe(status);
    expectNoLeak(`S9 ${tier}`, JSON.parse(res.body));
  });

  it("Pro positive control: 200 unlocked", async () => {
    const { handler } = await import("../../../netlify/functions/jobs-pro");
    const res = await handler(netlifyEvent(TOKENS.pro, { id: ID }));
    expect(res.statusCode).toBe(200);
    expectProUnlocked("S9 pro", JSON.parse(res.body));
  });
});

describe("S10 netlify jobs-top10", () => {
  it.each([["guest", 401], ["free", 403]] as Array<[Tier, number]>)("%s: %i and no sentinel in the error body", async (tier, status) => {
    const { handler } = await import("../../../netlify/functions/jobs-top10");
    const res = await handler(netlifyEvent(TOKENS[tier], {}, "POST", { candidate, limit: 10 }));
    expect(res.statusCode).toBe(status);
    expectNoLeak(`S10 ${tier}`, JSON.parse(res.body));
  });

  // The twin is the deployment that was actually serving two numbers, and until this cell nothing drove its Pro path:
  // every field this change adds there was unpinned, so reverting its `displaySumScore(shared.score)` to the raw
  // `shared.score` would have left every check in the repo green - the script that compares scoring functions never
  // compares the two handlers' served rows. Same assertions as S6's Pro cell, made against the handler's own body.
  it("Pro: the twin serves one number, its own parts and a revision on every row", async () => {
    seed({}, { scoredPro: true });
    const { handler } = await import("../../../netlify/functions/jobs-top10");
    const res = await handler(netlifyEvent(TOKENS.pro, {}, "POST", { candidate, limit: 10 }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.jobs.length).toBeGreaterThan(0);
    for (const row of body.jobs) {
      const job = row.job;
      // The other half of the invariant (26 Dec 2026): a reader WITH a resume gets a number on every row. Its pair is
      // the no-resume cell below, which asserts null on every row - so a regression in either direction reds one of
      // the two, and neither can pass by the other's absence.
      expect(typeof job.matchScore, `matchScore on ${job.id}`).toBe("number");
      expect(row.diagnostics.score, `diagnostics.score is the same number on ${job.id}`).toBe(job.matchScore);
      expect("breakdown" in row.diagnostics, `no second breakdown on ${job.id}`).toBe(false);
      expect(job.matchBreakdown, `matchBreakdown on ${job.id}`).not.toBeNull();
      const shares = job.matchBreakdown.shares;
      expect(shares, `shares on ${job.id}`).toBeTruthy();
      const sum = shares.skills + shares.experience + shares.seniority + shares.industry;
      if (job.matchScore > sum) {
        expect(job.matchBreakdown.floorApplied, `a floored number is marked on ${job.id}`).toBe(true);
      } else {
        expect(job.matchBreakdown.floorApplied, `an unfloored number carries no floor mark on ${job.id}`).toBeFalsy();
        expect(sum, `the shares add up to the headline on ${job.id}`).toBe(job.matchScore);
      }
      expect(typeof job.scoreRevision, `scoreRevision on ${job.id}`).toBe("string");
      expect(job.scoreRevision.length, `scoreRevision is not empty on ${job.id}`).toBeGreaterThan(0);
      expect("descriptionState" in job, `descriptionState is present on ${job.id}`).toBe(true);
    }
    const served = body.jobs.map((r: any) => r.job.matchScore);
    for (let i = 1; i < served.length; i++) expect(served[i - 1], `ordered by the number it prints at ${i}`).toBeGreaterThanOrEqual(served[i]);
  });
});

// ---- S11-S14 client service fallback / cache-miss paths --------------------------------------------------
/** Routes the service's relative fetches to the REAL route handlers, so server gating decides. */
async function stubFetchToRoutes() {
  const search = await import("@/app/api/jobs/search/route");
  const recommended = await import("@/app/api/jobs/recommended/route");
  const pro = await import("@/app/api/jobs/pro/route");
  const top10 = await import("@/app/api/jobs/top10/route");
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input), "http://localhost");
    const r = new Request(url, init);
    const method = (init.method || "GET").toUpperCase();
    calls.push(`${method} ${url.pathname}`);
    if (url.pathname === "/api/jobs/search") return search.GET(r);
    if (url.pathname === "/api/jobs/recommended") return recommended.GET(r);
    if (url.pathname === "/api/jobs/pro") return method === "POST" ? pro.POST(r) : pro.GET(r);
    if (url.pathname === "/api/jobs/top10") return top10.POST(r);
    throw new Error(`unexpected fetch ${url.pathname}`);
  });
  return calls;
}

describe("S11 service.getLiveJobs", () => {
  it("guest direct jobs_public fallback: masked, no sentinel", async () => {
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ pageSize: 10 });
    expect(res.jobs.length).toBeGreaterThan(0);
    res.jobs.forEach(expectMaskedJob);
    expectNoLeak("S11 guest", res);
  });

  it("client-claimed isPro with a Free session: unlock is refused server-side and rows stay masked", async () => {
    db.sessionToken = TOKENS.free;
    const calls = await stubFetchToRoutes();
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ pageSize: 10, isPro: true });
    expect(calls).toContain("POST /api/jobs/pro");
    expect(res.jobs.length).toBeGreaterThan(0);
    // The direct jobs_public path (node test env, no window) has no salary columns at the
    // view level, so Free salary stays masked here; the browser server-route path that
    // actually ships salary to Free is covered by S1/S3.
    res.jobs.forEach(expectMaskedJob);
    expectNoLeak("S11 claimed-pro free", res);
  });

  it("Pro positive control: client isPro + Pro session unlocks via /api/jobs/pro", async () => {
    db.sessionToken = TOKENS.pro;
    await stubFetchToRoutes();
    const { getLiveJobs } = await import("@/lib/jobs/service");
    expectProUnlocked("S11 pro", await getLiveJobs({ pageSize: 10, isPro: true }));
  });
});

describe("S12 service.getLiveJobById", () => {
  it("guest session: masked incl. salary, no sentinel", async () => {
    db.sessionToken = null;
    await stubFetchToRoutes();
    const { getLiveJobById } = await import("@/lib/jobs/service");
    const job = await getLiveJobById(ID, false);
    expect(job?.id).toBe(ID);
    expectMaskedJob(job);
    expectNoLeak("S12 guest", job);
  });

  // Node env has no window, so loadLiveJobById skips its /api/jobs/search?id= fetch and lands
  // on the direct jobs_public fallback, whose view carries no salary columns: masked even for
  // Free. The browser detail path (search?id= with the session token) is covered by S2.
  it.each([[false], [true]])("free session, isPro=%s (direct fallback): masked, no sentinel", async (claimedPro) => {
    db.sessionToken = TOKENS.free;
    await stubFetchToRoutes();
    const { getLiveJobById } = await import("@/lib/jobs/service");
    const job = await getLiveJobById(ID, claimedPro);
    expect(job?.id).toBe(ID);
    expectMaskedJob(job);
    expectNoLeak(`S12 free claimed=${claimedPro}`, job);
  });

  it("Pro positive control", async () => {
    db.sessionToken = TOKENS.pro;
    await stubFetchToRoutes();
    const { getLiveJobById } = await import("@/lib/jobs/service");
    expectProUnlocked("S12 pro", await getLiveJobById(ID, true));
  });
});

describe("S13 service.getAllActiveJobs (cached loader)", () => {
  it("masked on first load and on the cached second read", async () => {
    const { getAllActiveJobs } = await import("@/lib/jobs/service");
    for (const pass of ["miss", "hit"]) {
      const jobs = await getAllActiveJobs();
      expect(jobs.length, pass).toBeGreaterThan(0);
      jobs.forEach(expectMaskedJob);
      expectNoLeak(`S13 ${pass}`, jobs);
    }
  });
});

describe("S14 service.getTopRankedJobsForCandidate", () => {
  it("isPro=false short-circuits to []", async () => {
    const { getTopRankedJobsForCandidate } = await import("@/lib/jobs/service");
    expect(await getTopRankedJobsForCandidate(candidate as any, 10, false)).toEqual([]);
  });

  it("client-claimed isPro with a Free session: top10 403 -> []", async () => {
    db.sessionToken = TOKENS.free;
    await stubFetchToRoutes();
    const { getTopRankedJobsForCandidate } = await import("@/lib/jobs/service");
    expect(await getTopRankedJobsForCandidate(candidate as any, 10, true)).toEqual([]);
  });
});

// ---- S15 score inputs --------------------------------------------------------------------------------------
describe("S15 the revision hashes what the score reads, on both lanes (owner, 15 Dec)", () => {
  const variantB = {
    description: "DESC-SENTINEL Completely different Kubernetes Terraform Go role.",
    skills: [S.skill, "Go", "Kubernetes"],
    salary_text: `${S.salaryText} B`, salary_min: S.salaryMin, salary_max: S.salaryMax + 1, currency: "EUR", salary_period: "month",
  };
  const scores = (body: any) => body.jobs.map((j: any) => ({ id: j.id, scoreRevision: j.scoreRevision, matchScore: j.matchScore }));

  async function both(path: string, token: string | undefined, route: "search" | "recommended", opts: { scoredPro?: boolean } = {}) {
    const mod = route === "search" ? await import("@/app/api/jobs/search/route") : await import("@/app/api/jobs/recommended/route");
    seed({}, opts);
    const a = scores(await (await mod.GET(req(path, token))).json());
    seed(variantB, opts);
    const b = scores(await (await mod.GET(req(path, token))).json());
    return { a, b };
  }

  it.each([
    ["search list", "/api/jobs/search?limit=10", "search"],
    ["search detail", `/api/jobs/search?id=${ID}`, "search"],
    ["recommended", "/api/jobs/recommended?pageSize=10", "recommended"],
  ] as const)("%s: guest and Free revisions move when paid inputs change", async (_l, path, route) => {
    // Owner, 15 Dec: a Free reader's number is computed over the posting's skills, description and salary columns, so the
    // revision has to hash them too. It used to skip them on the unpaid lane, which meant a salary-only or skills-only
    // change kept the same Free revision and a cached Free score was served under a revision that no longer described its
    // inputs. Guests get no number, but their revision is stamped by the same function and moves the same way.
    // 21 Dec 2026 (#3068): the revision hashes the inputs a score was computed from, so a row with no computed score
    // carries no revision. This cell asserted "every row carries a revision", which was the unconditional stamp stated
    // as a rule - and a stamp on an unscored row is what made "revision present" unreadable as evidence.
    // Both directions are asserted, on purpose: a cell that only checked the null side would pass if the stamp
    // disappeared everywhere, which is the failure that put 25 "Not scored yet" cards on a Free page on 20 Dec.
    for (const tier of ["guest", "free"] as Tier[]) {
      const { a, b } = await both(path, TOKENS[tier], route);
      expect(a.length).toBeGreaterThan(0);
      const assertPair = (rows: any[], which: string) => {
        for (const x of rows) {
          if (x.matchScore === null) {
            expect(x.scoreRevision, `${route} ${tier} ${which} ${x.id}: no score, no revision`).toBeNull();
          } else {
            expect(typeof x.scoreRevision, `${route} ${tier} ${which} ${x.id}: a score carries a revision`).toBe("string");
            expect(x.scoreRevision.length, `${route} ${tier} ${which} ${x.id}`).toBeGreaterThan(0);
          }
        }
      };
      assertPair(a, "a");
      assertPair(b, "b");
      if (tier === "guest") {
        // A guest gets no number, so there is no score to hash and nothing for a revision to describe. Before #3068 the
        // stamp was unconditional and moved with the paid inputs; that movement is what this cell used to assert for a
        // guest, and it described a revision for a score that does not exist.
        expect(a.every((x: any) => x.matchScore === null && x.scoreRevision === null), `${route} guest`).toBe(true);
        expect(b.every((x: any) => x.matchScore === null && x.scoreRevision === null), `${route} guest`).toBe(true);
      } else if (a.every((x: any) => x.scoreRevision === null)) {
        // This lane serves no scores at all in this fixture - the recommended route to a Free reader with no parsed
        // resume - so there is no revision and nothing to move. Said out loud rather than skipped: the old cell passed
        // here by observing movement on rows that carried no score, which is the bug from the assertion side.
        expect(a.every((x: any) => x.matchScore === null), `${route} ${tier}: no score on any row`).toBe(true);
        expect(b.every((x: any) => x.scoreRevision === null), `${route} ${tier}: and none on the second read`).toBe(true);
      } else {
        // The movement this cell exists for, on the rows that carry a revision at all. A non-empty scored set is
        // required so the comparison cannot pass vacuously - that guard is the only reason the Free case above was
        // visible at all, so keep it on any movement assertion written here.
        const scored = (rows: any[]) => rows.filter((x) => x.scoreRevision !== null).map((x) => x.scoreRevision);
        expect(scored(a).length, `${route} ${tier}: at least one scored row, or the movement below is vacuous`).toBeGreaterThan(0);
        expect(scored(b), `${route} ${tier}`).not.toEqual(scored(a));
      }
    }
  });

  it("Pro positive control: scoreRevision changes when paid inputs change", async () => {
    // 21 Dec 2026 (#3068): this cell compared two arrays of unconditional stamps and called the difference movement. In
    // this fixture no reader had a parsed resume, so the search lane served no score to anyone: the Pro stamp moved
    // only because the stamp ignored the score, which is the defect the cells above were rewritten for. The control now
    // runs a Pro reader who can actually be scored - a parsed profile plus the step-2 flag the answers loader gates the
    // resume read on - and it demands a scored row before comparing anything. Without that guard the cell passes on a
    // page of nulls, which is how the defect survived a green suite.
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    try {
      const { a, b } = await both("/api/jobs/search?limit=10", TOKENS.pro, "search", { scoredPro: true });
      const scored = (rows: any[]) => rows.filter((x: any) => x.scoreRevision !== null);
      expect(a.length).toBeGreaterThan(0);
      expect(scored(a).length, "Pro control: at least one scored row, or the movement below is vacuous").toBeGreaterThan(0);
      expect(scored(a).every((x: any) => x.matchScore !== null && typeof x.scoreRevision === "string"), "a Pro row with a score carries a revision").toBe(true);
      expect(scored(b).map((x: any) => x.scoreRevision), "Pro positive control").not.toEqual(scored(a).map((x: any) => x.scoreRevision));
    } finally {
      delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
    }
  });

  it("scoreInputRevision unit contract: the digest covers every PAID_SCORE_INPUT_COLUMNS value on both lanes", async () => {
    const { scoreInputRevision } = await import("@/lib/matcher/scoring");
    // Mirrors the module-private PAID_SCORE_INPUT_COLUMNS in src/lib/matcher/scoring.ts (not exported; test-only PR).
    const PAID_SCORE_INPUT_COLUMNS = ["description", "skills", "salary_text", "salary_min", "salary_max", "currency", "salary_period"];
    const base = fullRow(ID, 1);
    const at = NOW;
    for (const col of PAID_SCORE_INPUT_COLUMNS) {
      const changed = { ...base, [col]: col === "skills" ? ["Other"] : col.startsWith("salary_m") ? 1 : `changed-${col}` };
      expect(scoreInputRevision(changed, false, at), col).not.toBe(scoreInputRevision(base, false, at));
      expect(scoreInputRevision(changed, true, at), `${col} (Pro control)`).not.toBe(scoreInputRevision(base, true, at));
    }
  });
});
