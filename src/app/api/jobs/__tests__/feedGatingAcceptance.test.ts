/**
 * Signed-in feed gating ACCEPTANCE pack (86-list rows 7 + 47). TEST-ONLY. Route level: the real
 * /api/jobs/search and /api/jobs/recommended handlers with EVERY flag those routes read turned ON,
 * guest vs signed-in Free vs Pro on the same job ids. Supabase is an in-memory fake (copied from
 * privacyIdentityMatrix.test.ts, #1037, plus imatch/not for saved-feed constraints); no DB, no network.
 *
 * Policy: owner salary decision 24 Nov + owner-2026-12-01-row49-row50:
 *   guest: salary masked, no employer identity; Free: salary when present, empty when absent (UI "Not
 *   disclosed"), no employer identity; Pro: full access.
 * Complements #1006 (flag matrix, ranking only) and #1037 (privacy matrix, flags at defaults).
 */
import { COMPANY_FILTER_REQUIRES_PRO } from "@/lib/jobs/companyFilterGate";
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
        // salary_min only (F3); other gte columns (posted_at windows) are not exercised here.
        if (p === "gte") return (c: string, v: any) => { preds.push((r) => r[c] != null && r[c] >= v); return b; };
        // Saved feed constraints (feedConstraints.ts): imatch = case-insensitive POSIX regex; not() negates.
        if (p === "filter") return (c: string, op: string, v: string) => { if (op === "imatch") preds.push((r) => new RegExp(v, "i").test(String(r[c] ?? ""))); return b; };
        if (p === "not") return (c: string, op: string, v: string) => { if (op === "imatch") preds.push((r) => !new RegExp(v, "i").test(String(r[c] ?? ""))); return b; };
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

const TOKEN = "qxid";
const SECRET = "test-hmac-secret-012345678901234567890";
const IDA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // salary present
const IDB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // salary absent
const IDC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // salary present, "Platform" title, posted 48h ago
const NOW = Date.now();
const iso = (h: number) => new Date(NOW - h * 3600e3).toISOString();
const LOGO_HOST = "https://fake.supabase.co/storage/v1/object/public/company-logos/";

const row = (id: string, h: number, slug: string, salary: boolean, title = "Backend Engineer") => ({
  id, title, company: `${slug[0].toUpperCase()}${slug.slice(1)} Corp`, company_id: `co-${slug}`, company_slug: slug,
  location: "Remote (Worldwide)", remote: true, is_remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide",
  job_type: "full-time", category: "engineering", country: "United States", country_code: "US", seniority: "mid",
  verified: true, source_type: "greenhouse", source: "greenhouse", status: "active", is_active: true, role_category: "backend",
  top_keywords: ["backend"], posted_at: iso(h), created_at: iso(h), first_seen_at: iso(h), discovered_at: iso(h), last_seen_at: iso(0),
  logo_url: `${LOGO_HOST}${slug}-job.png`,
  salary_text: salary ? "$123,456 - $123,999 /yr" : null, salary_min: salary ? 123456 : null, salary_max: salary ? 123999 : null,
  currency: salary ? "USD" : null, salary_period: salary ? "year" : null,
  apply_url: `https://jobs.${slug}.example/apply`, description: `Build services for ${slug}.`, skills: ["Node.js"],
  companies: { name: `${slug} Corp`, logo_url: `${LOGO_HOST}${slug}-joined.png`, domain: `${slug}.example`, canonical_domain: `www.${slug}.example`, category: null },
});

function seed() {
  db.tables = {
    jobs: [row(IDA, 1, "acmeqxid", true), row(IDB, 2, "borealqxid", false), row(IDC, 48, "cobaltqxid", true, "Platform Backend Engineer")],
    jobs_public: [],
    subscriptions: [{ user_id: "pro-1", status: "active", plan_id: "monthly", current_period_end: new Date(NOW + 864e6).toISOString(), grace_period_end: null, created_at: iso(24) }],
    user_preferences: ["free-1", "pro-1"].map((user_id) => ({ user_id, roles: ["Backend Engineer"], experience_level: "mid", remote_preference: "any", locations: [], employment_types: [], categories: ["engineering"] })),
    job_descriptions: [],
  };
}

const TOKENS = { guest: undefined, free: "tok-free", pro: "tok-pro" } as const;
type Tier = keyof typeof TOKENS;
const req = (url: string, token?: string) => new Request(`http://localhost${url}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const ROUTES = {
  search: async (tier: Tier, qs: Record<string, string | string[]> = {}) => {
    const { GET } = await import("@/app/api/jobs/search/route");
    const p = new URLSearchParams({ limit: "10" });
    for (const [k, v] of Object.entries(qs)) for (const x of ([] as string[]).concat(v)) p.append(k, x);
    const res = await GET(req(`/api/jobs/search?${p}`, TOKENS[tier]));
    return { status: res.status, body: await res.json() };
  },
  recommended: async (tier: Tier, qs: Record<string, string | string[]> = {}) => {
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const p = new URLSearchParams({ pageSize: "10" });
    for (const [k, v] of Object.entries(qs)) for (const x of ([] as string[]).concat(v)) p.append(k, x);
    const res = await GET(req(`/api/jobs/recommended?${p}`, TOKENS[tier]));
    return { status: res.status, body: await res.json() };
  },
};
type Route = keyof typeof ROUTES;
const byId = (body: any) => Object.fromEntries((body.jobs || []).map((j: any) => [j.id, j]));
const ids = (body: any) => (body.jobs || []).map((j: any) => j.id).sort();
const identityLeaks = (body: unknown) => JSON.stringify(body).toLowerCase().match(new RegExp(`[^"]*${TOKEN}[^"]*`, "g")) || [];

/** Every flag the two routes read, ON (production state 3 Dec). Shared cache has no Redis here, so it is bypassed. */
const ALL_FLAGS_ON = {
  TIER_CONTINUATION_ENABLED: "true", SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "pool-acceptance-1",
  CM_EXCLUDED_SKILLS_RPC: "1", CM_PREFERRED_SKILLS_RANKING: "1", NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS: "true",
};

let client: any;
beforeAll(async () => {
  client = ((await import("@supabase/supabase-js")) as any).__client;
  await Promise.all([import("@/app/api/jobs/search/route"), import("@/app/api/jobs/recommended/route")]);
}, 60000);
beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake", SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake", COMPANY_GROUP_ID_SECRET: SECRET, NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true", ...ALL_FLAGS_ON,
  });
  db.users = {
    "tok-free": { id: "free-1", email: "free@example.com", user_metadata: { is_pro: true } }, // client-editable claim must not unlock
    "tok-pro": { id: "pro-1", email: "pro@example.com", user_metadata: {} },
  };
  db.sessionToken = null;
  seed();
  (globalThis as any).__mockSupabaseClient = client;
});
afterEach(() => {
  for (const k of Object.keys(ALL_FLAGS_ON)) delete process.env[k];
  delete (globalThis as any).__mockSupabaseClient;
  vi.unstubAllGlobals();
  vi.resetModules();
});

const ROUTE_NAMES: Route[] = ["search", "recommended"];
const TIERS: Tier[] = ["guest", "free", "pro"];
const CELLS = ROUTE_NAMES.flatMap((r) => TIERS.map((t) => [r, t] as const));
const ALL = [IDA, IDB, IDC].sort();
const SALARY = "$123,456 - $123,999 /yr";
const SALARY_KEYS = ["salary", "salary_display", "salary_original"];
/** Owner matrix: expected per audience. */
const EXPECT = {
  guest: { salaryPresent: "", identity: false, scored: false },
  free: { salaryPresent: SALARY, identity: false, scored: true },
  pro: { salaryPresent: SALARY, identity: true, scored: true },
} as const;

describe("A0 flags: every flag the routes read is ON, enforce build set", () => {
  it("the saved-feed enforce gate reads true on the server", async () => {
    const { savedFeedConstraintsEnforcedFor } = await import("@/lib/preferences/feedConstraints");
    expect(savedFeedConstraintsEnforcedFor(null)).toBe(true);
    for (const [k, v] of Object.entries(ALL_FLAGS_ON)) expect(process.env[k]).toBe(v);
  });
});

describe("A1 owner matrix per route x audience (all flags ON)", () => {
  it.each(CELLS)("%s / %s", async (route, tier) => {
    const { status, body } = await ROUTES[route](tier);
    expect(status).toBe(200);
    expect(ids(body)).toEqual(ALL);
    const jobs = byId(body);
    const e = EXPECT[tier];
    for (const id of [IDA, IDC]) expect(jobs[id].salary).toBe(e.salaryPresent);
    for (const k of SALARY_KEYS) expect(jobs[IDB][k] || "", `absent salary ${k} is never invented`).toBe("");
    if (tier === "guest") for (const id of ALL) expect(jobs[id].salary_display ?? null).toBeNull();
    for (const id of ALL) {
      const j = jobs[id];
      if (e.identity) {
        expect(j.company).toMatch(/qxid Corp$/);
        expect(j.companyId).toMatch(/^co-/);
        expect(j.applyUrl).toMatch(/^https:\/\/jobs\./);
      } else {
        expect(j.company).toBe("Verified Employer");
        expect(j.companyId ?? j.company_id ?? null).toBeNull();
        expect(j.companyGroupId).toMatch(/^[0-9a-f]{12}$/);
        expect(j.applyUrl).toBe("");
        expect(j.logoUrl ?? null).toBeNull();
      }
      expect(j.matchScore === null).toBe(!e.scored);
    }
    expect(body.isPro).toBe(tier === "pro");
  });
});

describe("A2 identical job ids across guest / Free / Pro", () => {
  const PUBLIC = ["title", "location", "postedAt", "firstSeenAt", "country", "type", "remote", "remoteScope", "category"];
  it.each(ROUTE_NAMES)("%s: same ids; guest vs Free differ only in salary + score; Pro shares every public field", async (route) => {
    const [g, f, p] = await Promise.all(TIERS.map(async (t) => byId((await ROUTES[route](t)).body)));
    expect(Object.keys(g).sort()).toEqual(ALL);
    expect(Object.keys(f).sort()).toEqual(ALL);
    expect(Object.keys(p).sort()).toEqual(ALL);
    const drop = (j: any, keys: string[]) => Object.fromEntries(Object.entries(j).filter(([k]) => !keys.includes(k)));
    // The rung marker is a signed-in reader's own addition (tierProvenance on recommended, relaxation on search),
    // not a public field: it is dropped here alongside the salary and score differences this case already excludes.
    const MARKERS = ["tierProvenance", "relaxation"];
    for (const id of ALL) {
      expect(drop(f[id], [...SALARY_KEYS, "matchScore", ...MARKERS])).toEqual(drop(g[id], [...SALARY_KEYS, "matchScore", ...MARKERS]));
      for (const k of PUBLIC) expect(p[id][k], `${route} ${id} ${k}`).toEqual(f[id][k]);
      expect(p[id].salary).toBe(f[id].salary);
    }
  });

  it.each(TIERS)("%s: search and recommended agree on salary, employer and group id for each job", async (tier) => {
    const [s, r] = [byId((await ROUTES.search(tier)).body), byId((await ROUTES.recommended(tier)).body)];
    for (const id of ALL) for (const k of ["salary", "company", "companyId", "companyGroupId", "applyUrl"]) expect(r[id][k], `${tier} ${id} ${k}`).toEqual(s[id][k]);
  });
});

const CONSTRAINT_QS = { excludeTitle: "Platform", includeCompany: ["Acmeqxid Corp", "Borealqxid Corp"], excludeCompany: "Borealqxid Corp", datePosted: "24h" };
describe("A3 row 47: no employer identity reaches guest or Free bodies", () => {
  it.each(CELLS.filter(([, t]) => t !== "pro"))("%s / %s, plain and with every saved-feed param", async (route, tier) => {
    for (const qs of [{}, CONSTRAINT_QS]) expect(identityLeaks((await ROUTES[route](tier, qs)).body)).toEqual([]);
  });
  it.each(ROUTE_NAMES)("Pro control on %s: the detector fires", async (route) => {
    expect(identityLeaks((await ROUTES[route]("pro")).body).length).toBeGreaterThan(0);
  });
});

describe("A4 saved-feed constraints are enforced for signed-in users (enforce build set)", () => {
  const SINGLE: Array<[string, Record<string, string | string[]>, string[]]> = [
    ["excludeTitle", { excludeTitle: "platform" }, [IDA, IDB]],
    ["excludeCompany", { excludeCompany: "ACMEQXID CORP" }, [IDB, IDC]],
    // Owner, 11 Dec: an explicit date window is never relaxed, so the 48h-old row no longer fills the page.
    // This supersedes the 9 Dec T6 decision below, which is kept and rewritten to assert the exemption.
    ["datePosted 24h (IDC is 48h old)", { datePosted: "24h" }, [IDA, IDB]],
    ["all combined (AND)", CONSTRAINT_QS, [IDA]],
  ];
  // Owner, 6 Dec: includeCompany was paid-only (it unmasks a locked employer). Owner, 12 Dec: the lock is off,
  // so a Free account's includeCompany filters like everyone else's. The assertions read the gate, so flipping
  // COMPANY_FILTER_REQUIRES_PRO back restores and re-asserts the 6 Dec policy with no edit here.
  it.each(ROUTE_NAMES)("%s / free: includeCompany follows the company gate", async (route) => {
    const { status, body } = await ROUTES[route]("free", { includeCompany: "acmeqxid corp" });
    expect(status).toBe(200);
    expect(ids(body)).toEqual(COMPANY_FILTER_REQUIRES_PRO ? [...ALL].sort() : [IDA]);
  });
  it.each(ROUTE_NAMES)("%s / pro: includeCompany still filters to the named company", async (route) => {
    const { status, body } = await ROUTES[route]("pro", { includeCompany: "acmeqxid corp" });
    expect(status).toBe(200);
    expect(ids(body)).toEqual([IDA]);
  });
  it.each(CELLS.filter(([, t]) => t !== "guest").flatMap(([r, t]) => SINGLE.map(([n, qs, want]) => [r, t, n, qs, want] as const)))(
    "%s / %s: %s", async (route, tier, _n, qs, want) => {
      const { status, body } = await ROUTES[route](tier, qs);
      expect(status).toBe(200);
      // Owner 11 Dec supersedes 9 Dec (T6): an explicit datePosted window is never relaxed, so the 48h-old row does
      // not follow as a continuation row on any route. The window's own rows are the whole answer.
      expect(ids(body)).toEqual([...want].sort());
    });

  // Owner, 11 Dec: the date window is exempt from the ladder. This case used to pin the opposite (9 Dec, T6: the
  // 48h-old row appears as a continuation tier with `date` provenance). It is rewritten rather than deleted so the
  // supersession is visible: the row must NOT appear, and no row may name `date` as a relaxation.
  it.each(["free", "pro"] as const)("recommended / %s: an explicit datePosted window is never relaxed (supersedes 9 Dec T6)", async (tier) => {
    const { body } = await ROUTES.recommended(tier, { datePosted: "24h" });
    expect(body.jobs.find((j: any) => j.id === IDC)).toBeUndefined();
    for (const j of body.jobs) {
      expect((j.tierProvenance?.relaxations ?? [])).not.toContain("date");
      expect(j.tierProvenance?.tier ?? 0).toBe(0); // and nothing else fills in behind the window either
    }
  });

  it.each(ROUTE_NAMES)("%s: includeCompany without the service key never broadens and never narrows for Free", async (route) => {
    // While the gate is on the constraint is dropped before the service-key check, so the request answers 200
    // with the jobs_public feed. With the gate off it reaches the same fail-closed 503 excludeCompany gets,
    // because jobs_public cannot express a company constraint at all. Either way it never broadens the set.
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const { status, body } = await ROUTES[route]("free", { includeCompany: "Acmeqxid Corp" });
    if (COMPANY_FILTER_REQUIRES_PRO) {
      expect(status).toBe(200);
      expect(body.jobs).toEqual([]);
    } else {
      expect(status).toBe(503);
      expect(body.jobs).toEqual([]);
    }
  });

  it.each(ROUTE_NAMES)("%s: open company constraints (excludeCompany) without the service key still fail closed (503), never broaden", async (route) => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const { status, body } = await ROUTES[route]("free", { excludeCompany: "Acmeqxid Corp" });
    expect(status).toBe(503);
    expect(body.jobs).toEqual([]);
  });
});

// FINDING F5 (new, row 47): the saved-feed company params are a second masked-employer oracle, on BOTH routes,
// for guests and Free (#1037 F1 covered only ?company= on search).
// FIXED for includeCompany (owner, 6 Dec: it is paid-only, the server drops it for guests/Free) - its policy
// assertion is a normal test now. excludeCompany stays open to everyone (owner, 6 Dec), so its oracle remains:
// EVIDENCE pins today's behavior; POLICY is it.fails and turns red when fixed.
const NON_PRO = CELLS.filter(([, t]) => t !== "pro");
const OPEN_ORACLE = NON_PRO.map(([r, t]) => [r, t, "excludeCompany"] as const);
describe("FINDING F5: non-Pro includeCompany/excludeCompany narrow results by masked employer name", () => {
  // Owner, 12 Dec: with the company gate off this is the accepted trade - a non-Pro account can narrow by
  // employer name. The assertion follows the gate instead of pretending the leak is closed.
  it.each(NON_PRO)("POLICY (gate-aware) %s / %s ?includeCompany=<name>", async (route, tier) => {
    const a = ids((await ROUTES[route](tier, { includeCompany: "Acmeqxid Corp" })).body);
    const b = ids((await ROUTES[route](tier, { includeCompany: "Borealqxid Corp" })).body);
    if (COMPANY_FILTER_REQUIRES_PRO) expect(a).toEqual(b);
    else expect(a).not.toEqual(b);
  });
  it.each(OPEN_ORACLE)("EVIDENCE %s / %s ?%s=<name>: result set depends on the hidden employer", async (route, tier, param) => {
    const a = ids((await ROUTES[route](tier, { [param]: "Acmeqxid Corp" })).body);
    const b = ids((await ROUTES[route](tier, { [param]: "Borealqxid Corp" })).body);
    expect(a).not.toEqual(b);
  });
  it.fails.each(OPEN_ORACLE)("POLICY %s / %s ?%s=<name>: a masked attribute must not change the non-Pro result set", async (route, tier, param) => {
    const a = ids((await ROUTES[route](tier, { [param]: "Acmeqxid Corp" })).body);
    const b = ids((await ROUTES[route](tier, { [param]: "Borealqxid Corp" })).body);
    expect(a).toEqual(b);
  });
});
