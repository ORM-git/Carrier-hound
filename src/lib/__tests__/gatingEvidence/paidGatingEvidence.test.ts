/**
 * Paid-gating evidence (5 Dec): three owner rules x four serving paths x three audiences.
 *   R1 Guests and non-Pro never get a numeric match score (null and absent both count as "no score").
 *   R2 Non-Pro keywords are title-only: never stored top_keywords, never description-derived, under ANY field name.
 *   R3 Guests: salary masked. Signed-in Free and Pro: salary when present, empty when absent (UI shows "Not disclosed").
 *      Location: every API path serves it to all audiences; the guest lock is UI-only (src/components/jobs, #1186-owned).
 * Paths: P1 Next /api/jobs/search (list + detail), P2 Next /api/jobs/recommended, P3 netlify jobs-search (list + detail),
 *        P4 client src/lib/jobs/service.ts (server passthrough + direct jobs_public fallback + getLiveJobById fallback).
 * Matrix and verdicts: docs/verify/paid-gating-matrix.md. Tests named "KNOWN LEAK" pin current leaking behaviour in a
 * #1186-owned file; they flip red when that file is fixed, which is the cue to turn them into PASS assertions.
 * Synthetic rows + in-memory Supabase fake only; real route handlers and real entitlement.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { extractTopKeywords } from "@/lib/jobs/highVolumeEnrichment";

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
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

// ---- Fixture ------------------------------------------------------------------------------------------------
// Lives only in the locked description and the stored keywords derived from it; never in a title.
const KW = "gatekwsentinelzq";
const ID_PAID = "11111111-1111-4111-8111-111111111111"; // salary present
const ID_NOSAL = "22222222-2222-4222-8222-222222222222"; // salary absent
const TITLE = "Backend Engineer";
const NOW = Date.now();
const iso = (h: number) => new Date(NOW - h * 3600e3).toISOString();
const SALARY = /987,?654/;

const row = (id: string, hoursAgo: number, salary: boolean) => ({
  id, title: TITLE, company: "Zqxv Gate Holdings", company_id: "co-gate", location: "Berlin, Germany",
  remote: true, is_remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", job_type: "full-time",
  category: "engineering", country: "Germany", country_code: "DE", seniority: "mid", verified: true, source_type: "greenhouse",
  status: "active", is_active: true, role_category: "backend",
  top_keywords: ["backend", KW], keywords: [KW], tags: [KW], // stored keyword column plus look-alike field names
  posted_at: iso(hoursAgo), created_at: iso(hoursAgo), first_seen_at: iso(hoursAgo), last_seen_at: iso(0), logo_url: null,
  salary_text: salary ? "EUR 987,654 - 987,659" : null, salary_min: salary ? 987654 : null, salary_max: salary ? 987659 : null,
  currency: salary ? "USD" : null, salary_period: salary ? "year" : null,
  apply_url: "https://apply.example/1", description: `Build ${KW} services in Node.js.`, skills: ["Node.js", KW],
  companies: { name: "Zqxv Gate Holdings", logo_url: null, domain: null, canonical_domain: null, category: null },
});
// Mirrors the jobs_public view: no salary columns, gated columns constant, but it DOES carry top_keywords.
const VIEW = ["id", "title", "location", "remote", "remote_scope", "remote_eligibility", "job_type", "category", "country", "country_code",
  "seniority", "verified", "source_type", "first_seen_at", "last_seen_at", "posted_at", "created_at", "status", "is_active",
  "role_category", "top_keywords", "is_remote"];
const viewRow = (r: Record<string, any>) => ({
  ...Object.fromEntries(VIEW.map((c) => [c, r[c]])), company: "Verified Employer", salary_text: null, description: null, apply_url: null, skills: [],
});

function seed() {
  const jobs = [row(ID_PAID, 1, true), row(ID_NOSAL, 2, false)];
  const prefsRow = (user_id: string) => ({ user_id, roles: [TITLE], experience_level: "mid", remote_preference: "any", locations: [], employment_types: [], categories: ["engineering"] });
  db.tables = {
    jobs,
    jobs_public: jobs.map(viewRow),
    subscriptions: [{ user_id: "pro-1", status: "active", plan_id: "monthly", current_period_end: new Date(NOW + 10 * 864e5).toISOString(), grace_period_end: null, created_at: iso(24) }],
    user_preferences: [prefsRow("free-1"), prefsRow("pro-1")],
    job_descriptions: [],
  };
}
const prefs = { roles: [TITLE], experienceLevel: "mid", remotePreference: "any", locations: [], employmentTypes: [], categories: ["engineering"] } as any;

// ---- Audiences ------------------------------------------------------------------------------------------------
const TOKENS = { guest: undefined, free: "tok-free", pro: "tok-pro" } as const;
type Who = keyof typeof TOKENS;
const NON_PRO: Who[] = ["guest", "free"];

// ---- Rule checks ------------------------------------------------------------------------------------------------
/** R1: every number under a score-like key, at any depth (matchScore, _matchScore, fitScore, score, ...). */
function numericScores(body: unknown): string[] {
  const hits: string[] = [];
  const walk = (v: unknown, path: string, key: string) => {
    if (typeof v === "number" && /score/i.test(key)) hits.push(`${path} = ${v}`);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, key));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`, k);
  };
  walk(body, "$", "");
  return hits;
}
const expectNoScore = (where: string, body: any, jobs: any[]) => {
  expect(jobs.length, `${where}: no jobs served`).toBeGreaterThan(0);
  expect(numericScores(body), `${where}: numeric score served`).toEqual([]);
  // Present-but-null and absent are both "no score"; 0 or a numeric string is not.
  for (const j of jobs) {
    if ("matchScore" in j) expect(j.matchScore, `${where}: matchScore present must be null`).toBeNull();
    expect(j.matchScore ?? null).toBeNull();
  }
};
/** R2: the sentinel nowhere (any field name), and any keyword list is a subset of the title-only extraction. */
const TITLE_ONLY = new Set(extractTopKeywords(TITLE, null, null, 8));
const expectTitleOnlyKeywords = (where: string, body: any, jobs: any[]) => {
  expect(JSON.stringify(body).toLowerCase(), `${where}: description keyword leaked`).not.toContain(KW);
  for (const j of jobs) {
    for (const k of ["top_keywords", "topKeywords", "keywords", "tags"]) {
      if (j[k] == null) continue;
      for (const w of j[k]) expect(TITLE_ONLY.has(w), `${where}: ${k} "${w}" is not title-derived`).toBe(true);
    }
  }
};
/** R3. */
const byId = (jobs: any[], id: string) => jobs.find((j) => j.id === id);
const expectGuestSalaryMasked = (where: string, body: any, jobs: any[]) => {
  expect(JSON.stringify(body), `${where}: guest salary leaked`).not.toMatch(SALARY);
  for (const j of jobs) expect(j.salary || "", `${where}: guest salary`).toBe("");
};
const expectSignedInSalary = (where: string, jobs: any[]) => {
  expect(String(byId(jobs, ID_PAID)?.salary || ""), `${where}: salary present must be shown`).toMatch(SALARY);
  const none = byId(jobs, ID_NOSAL);
  if (none) expect(none.salary || "", `${where}: absent salary must be empty (UI renders "Not disclosed")`).toBe("");
};
const expectLocationServed = (where: string, jobs: any[]) => {
  for (const j of jobs) expect(String(j.location || ""), `${where}: location`).toBe("Berlin, Germany");
};

// ---- Path adapters: each returns { body, jobs } for an audience ----------------------------------------------------
const req = (url: string, token?: string) => new Request(`http://localhost${url}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const netlifyEvent = (token: string | undefined, query: Record<string, string>) => ({
  httpMethod: "GET", queryStringParameters: query, body: null,
  headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "x-forwarded-for": `10.0.2.${Math.floor(Math.random() * 250)}` },
});
type Served = { body: any; jobs: any[] };
const PATHS: Record<string, (who: Who) => Promise<Served>> = {
  "P1 search list": async (who) => {
    const { GET } = await import("@/app/api/jobs/search/route");
    const body = await (await GET(req("/api/jobs/search?limit=10", TOKENS[who]))).json();
    return { body, jobs: body.jobs };
  },
  "P1 search detail": async (who) => {
    const { GET } = await import("@/app/api/jobs/search/route");
    const body = await (await GET(req(`/api/jobs/search?id=${ID_PAID}`, TOKENS[who]))).json();
    return { body, jobs: body.jobs };
  },
  "P2 recommended": async (who) => {
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const body = await (await GET(req("/api/jobs/recommended?pageSize=10", TOKENS[who]))).json();
    return { body, jobs: body.jobs };
  },
  "P3 netlify list": async (who) => {
    const { handler } = await import("../../../../netlify/functions/jobs-search");
    const body = JSON.parse((await handler(netlifyEvent(TOKENS[who], { limit: "10" }) as any)).body);
    return { body, jobs: body.jobs };
  },
  "P3 netlify detail": async (who) => {
    const { handler } = await import("../../../../netlify/functions/jobs-search");
    const body = JSON.parse((await handler(netlifyEvent(TOKENS[who], { id: ID_PAID }) as any)).body);
    return { body, jobs: body.jobs };
  },
  // Client service through the server (the browser's normal path): fetch is routed to the real Next handlers.
  "P4 client via search": async (who) => {
    db.sessionToken = TOKENS[who] ?? null;
    await stubFetchToRoutes();
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const body = await getLiveJobs({ pageSize: 10, baseUrl: "http://localhost", isPro: who === "pro" });
    return { body, jobs: body.jobs };
  },
  "P4 client via recommended": async (who) => {
    db.sessionToken = TOKENS[who] ?? null;
    await stubFetchToRoutes();
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const body = await getLiveJobs({ pageSize: 10, sortBy: "match", preferences: prefs, baseUrl: "http://localhost", isPro: who === "pro" });
    return { body, jobs: body.jobs };
  },
};
// Client direct jobs_public fallback (server unreachable): no baseUrl and no window, so getLiveJobs reads the view itself.
async function clientDirectFallback(who: Who): Promise<Served> {
  db.sessionToken = TOKENS[who] ?? null;
  await stubFetchToRoutes();
  const { getLiveJobs } = await import("@/lib/jobs/service");
  const body = await getLiveJobs({ pageSize: 10, sortBy: "match", preferences: prefs, isPro: who === "pro" });
  return { body, jobs: body.jobs };
}
async function clientDetailFallback(who: Who): Promise<Served> {
  db.sessionToken = TOKENS[who] ?? null;
  await stubFetchToRoutes();
  const { getLiveJobById } = await import("@/lib/jobs/service");
  const job = await getLiveJobById(ID_PAID, who === "pro");
  return { body: job, jobs: job ? [job] : [] };
}

async function stubFetchToRoutes() {
  const search = await import("@/app/api/jobs/search/route");
  const recommended = await import("@/app/api/jobs/recommended/route");
  const pro = await import("@/app/api/jobs/pro/route");
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input), "http://localhost");
    const r = new Request(url, init);
    if (url.pathname === "/api/jobs/search") return search.GET(r);
    if (url.pathname === "/api/jobs/recommended") return recommended.GET(r);
    if (url.pathname === "/api/jobs/pro") return (init.method || "GET").toUpperCase() === "POST" ? pro.POST(r) : pro.GET(r);
    throw new Error(`unexpected fetch ${url.pathname}`);
  });
}

let client: any;
beforeAll(async () => {
  client = ((await import("@supabase/supabase-js")) as any).__client;
  await Promise.all([import("@/app/api/jobs/search/route"), import("@/app/api/jobs/recommended/route"), import("@/lib/jobs/service"),
    import("../../../../netlify/functions/jobs-search")]);
}, 60000);
beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
    SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  db.users = {
    "tok-free": { id: "free-1", email: "free@example.com", user_metadata: { is_pro: true, isPro: true, plan: "pro" } }, // client-editable claims must not unlock
    "tok-pro": { id: "pro-1", email: "pro@example.com", user_metadata: {} },
  };
  db.sessionToken = null;
  seed();
  (globalThis as any).__mockSupabaseClient = client;
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.unstubAllGlobals();
  vi.resetModules();
});

// ---- R1-R3 on every path that passes --------------------------------------------------------------------------------
describe.each(Object.keys(PATHS))("%s", (path) => {
  it.each(NON_PRO)("R1 %s: no numeric match score (null or absent)", async (who) => {
    const { body, jobs } = await PATHS[path](who);
    expectNoScore(`${path} ${who}`, body, jobs);
  });

  it.each(NON_PRO)("R2 %s: title-only keywords under every field name", async (who) => {
    const { body, jobs } = await PATHS[path](who);
    expectTitleOnlyKeywords(`${path} ${who}`, body, jobs);
  });

  it("R3 guest: salary masked; location served (guest lock is UI-only)", async () => {
    const { body, jobs } = await PATHS[path]("guest");
    expectGuestSalaryMasked(`${path} guest`, body, jobs);
    expectLocationServed(`${path} guest`, jobs);
  });

  it.each(["free", "pro"] as Who[])("R3 %s: salary when present, empty when absent; location served", async (who) => {
    const { jobs } = await PATHS[path](who);
    expectSignedInSalary(`${path} ${who}`, jobs);
    expectLocationServed(`${path} ${who}`, jobs);
  });

  it("Pro control: stored keywords served (proves the R2 detector can fire on this path)", async () => {
    const { body } = await PATHS[path]("pro");
    expect(JSON.stringify(body)).toContain(KW);
  });
});

describe("Pro control: numeric score where the path scores at all", () => {
  it.each(["P1 search list", "P1 search detail", "P2 recommended", "P4 client via search", "P4 client via recommended"])("%s", async (path) => {
    const { body } = await PATHS[path]("pro");
    expect(numericScores(body).length, `${path}: Pro lost its score (R1 detector self-check)`).toBeGreaterThan(0);
  });
  it("P3 netlify emits no score for anyone, Pro included (no score code on that path)", async () => {
    for (const p of ["P3 netlify list", "P3 netlify detail"]) expect(numericScores((await PATHS[p]("pro")).body)).toEqual([]);
  });
});

// ---- Cross-path agreement: the same audience gets the same gating verdict everywhere -------------------------------
const verdict = ({ body, jobs }: Served) => ({
  numericScore: numericScores(body).length > 0,
  descriptionKeyword: JSON.stringify(body).toLowerCase().includes(KW),
  salaryShown: SALARY.test(String(byId(jobs, ID_PAID)?.salary || "")),
  location: byId(jobs, ID_PAID)?.location ?? null,
});
describe("Netlify and client paths agree with the Next paths", () => {
  it.each(["guest", "free", "pro"] as Who[])("%s: one verdict across every path", async (who) => {
    const reference = verdict(await PATHS["P1 search list"](who));
    for (const path of Object.keys(PATHS)) {
      const v = verdict(await PATHS[path](who));
      // Pro on netlify has no score code at all (a Pro under-serve, not a leak): compare the rest.
      if (who === "pro" && path.startsWith("P3")) { v.numericScore = reference.numericScore; }
      expect(v, `${path} disagrees with P1 for ${who}`).toEqual(reference);
    }
  });
});

// ---- P4 client direct fallbacks (server unreachable) ----------------------------------------------------------------
describe("P4 client direct jobs_public fallback", () => {
  it("R1 guest: no numeric score", async () => {
    const s = await clientDirectFallback("guest");
    expectNoScore("P4 direct guest", s.body, s.jobs);
  });
  it.each(NON_PRO)("R2 %s: title-only keywords", async (who) => {
    const s = await clientDirectFallback(who);
    expectTitleOnlyKeywords(`P4 direct ${who}`, s.body, s.jobs);
  });
  it("R3 guest: salary masked, location served", async () => {
    const s = await clientDirectFallback("guest");
    expectGuestSalaryMasked("P4 direct guest", s.body, s.jobs);
    expectLocationServed("P4 direct guest", s.jobs);
  });
  it("R1/R3 Pro control: server unlock restores score and salary", async () => {
    const s = await clientDirectFallback("pro");
    expect(numericScores(s.body).length).toBeGreaterThan(0);
    expectSignedInSalary("P4 direct pro", s.jobs);
  });

  // KNOWN LEAK, pinned: service.ts getLiveJobs computes freeCardScore() for a signed-in Free session on this
  // fallback (owner 28 Nov policy, superseded by R1). Fix lives in src/lib/jobs/service.ts (#1186-owned).
  // When this goes red, the leak is fixed: replace it with expectNoScore.
  it("KNOWN LEAK R1 free: direct fallback still serves a numeric Free score", async () => {
    const s = await clientDirectFallback("free");
    expect(typeof byId(s.jobs, ID_PAID)?.matchScore).toBe("number");
    expect(String(byId(s.jobs, ID_PAID)?.scoreRevision)).toContain(".f.");
  });

  // KNOWN GAP (not a leak), pinned: jobs_public has no salary columns and service.ts hard-codes salary "" on
  // this fallback, so Free sees "Not disclosed" even when a salary exists. Fix needs service.ts (#1186-owned)
  // plus the jobs_public view (owner SQL, row 9 F4).
  it("KNOWN GAP R3 free: direct fallback shows no salary even when present", async () => {
    const s = await clientDirectFallback("free");
    expect(byId(s.jobs, ID_PAID)?.salary).toBe("");
    expectLocationServed("P4 direct free", s.jobs);
  });
});

describe("P4 client getLiveJobById direct fallback (node: no window, so no server fetch)", () => {
  it.each(NON_PRO)("%s: no score, title-only keywords, salary empty", async (who) => {
    const s = await clientDetailFallback(who);
    expectNoScore(`P4 detail ${who}`, s.body, s.jobs);
    expectTitleOnlyKeywords(`P4 detail ${who}`, s.body, s.jobs);
    expect(s.jobs[0].salary).toBe("");
    expectLocationServed(`P4 detail ${who}`, s.jobs);
  });
});
