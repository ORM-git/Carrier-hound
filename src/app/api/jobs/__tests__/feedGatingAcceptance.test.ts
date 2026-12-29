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
import { OPEN_ROWS_PER_CATEGORY } from "@/lib/jobs/openRows";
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
    // Owner, 14 Dec: the number is the parsed resume against the job, so a signed-in reader needs one to be scored at
    // all. The rows below are what makes `scored: true` true for Free and Pro in EXPECT.
    onboarding_resume_profiles: ["free-1", "pro-1"].map((user_id) => ({
      user_id, parse_status: "parsed", source_storage_path: `resumes/${user_id}.pdf`,
      profile: { jobTitles: ["Backend Engineer"], skills: ["Node.js"], preferredRoles: ["Backend Engineer"], education: [], yearsOfExperience: 4, location: null },
    })),
    onboarding_resume_uploads: ["free-1", "pro-1"].map((user_id) => ({ user_id, storage_path: `resumes/${user_id}.pdf` })),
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
  NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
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
    // A signed-in reader with no preferences row: the relevance gate has nothing to apply, so this is the one
    // signed-in case that must see exactly the guest list.
    "tok-free-noanswers": { id: "free-noanswers", email: "noanswers@example.com", user_metadata: {} },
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
    // Owner, 19 Dec: a signed-in Free reader's page 1 carries the first five rows open, on every route. Pinned here as
    // a count against the rows the page actually served, and every row past them keeps the masked contract below.
    const openedIds = tier === "free"
      ? ALL.filter((id) => jobs[id].comp_masked === false)
      : [];
    if (tier === "free") {
      expect(openedIds, "the first five rows are open on page 1").toHaveLength(
        Math.min(OPEN_ROWS_PER_CATEGORY, Object.keys(jobs).length)
      );
    }
    for (const id of [IDA, IDC]) expect(jobs[id].salary).toBe(e.salaryPresent);
    for (const k of SALARY_KEYS) expect(jobs[IDB][k] || "", `absent salary ${k} is never invented`).toBe("");
    if (tier === "guest") for (const id of ALL) expect(jobs[id].salary_display ?? null).toBeNull();
    for (const id of ALL) {
      const j = jobs[id];
      if (e.identity) {
        expect(j.company).toMatch(/qxid Corp$/);
        expect(j.companyId).toMatch(/^co-/);
        expect(j.applyUrl).toMatch(/^https:\/\/jobs\./);
      } else if (openedIds.includes(id)) {
        // The open card names its employer. 21 Dec: it now also carries the employer's own apply destination on the
        // recommended route (openRowHydrate.ts) - the card had offered to apply and then answered with the paywall.
        // The search route's open rows still carry none until its own PR lands, so the link is asserted per route; a
        // masked row carries neither link nor destination, asserted below and untouched.
        // Which id field carries that identity is the route's own shape - the recommended route sends companyId, the
        // search route the keyed companyGroupId - so the assertion is that one of them is there, not which.
        expect(j.company).toMatch(/qxid Corp$/);
        expect(j.companyId ?? j.company_id ?? j.companyGroupId ?? null).not.toBeNull();
        if (route === "recommended") expect(j.applyUrl).toMatch(/^https:\/\/jobs\./);
        else expect(j.applyUrl).toBe("");
      } else {
        expect(j.company).toBe("Verified Employer");
        expect(j.companyId ?? j.company_id ?? null).toBeNull();
        expect(j.companyGroupId).toMatch(/^[0-9a-f]{12}$/);
        expect(j.applyUrl).toBe("");
        expect(j.logoUrl ?? null).toBeNull();
      }
      expect(j.matchScore === null).toBe(!e.scored);
      // Claude, 25 Dec, on the A2 allowance: an allowance is not an assertion. If the hydration stopped running for a
      // signed-in reader, both sides of that comparison would answer null, compare equal and stay green - so the state
      // is pinned to the tier here, on the rows themselves. The two routes hydrate different populations, and the pin
      // says which rather than assuming one:
      //   - search reads the posting text only for Pro and for a reader whose card prints a number (search/route.ts,
      //     needsDescriptionHydration = isPro || scoreReadsSkills), so a guest's row there is neither scored nor
      //     hydrated and carries null;
      //   - recommended reads it for every reader - the hydration loop has no tier gate (recommended/route.ts), which
      //     its own "guest all" baseline shows by carrying the state on all seven rows.
      // Either way, the population the read ran for names what the read came to, and that is what a stopped hydrate
      // takes away. The two answers mean different things and must not be read as one: `empty` means the read ran and
      // resolved nothing, `null` means the body was never asked for - so "no text to resolve" is not "the read did not
      // happen".
      if (tier === "guest" && route === "search") {
        expect(j.matchScore, `${route} ${tier} ${id} is unscored`).toBeNull();
        expect(j.descriptionState, `${route} ${tier} ${id} is not hydrated`).toBeNull();
      } else {
        expect(j.descriptionState, `${route} ${tier} ${id} names the read behind its score`).toBeTruthy();
      }
    }
    expect(body.isPro).toBe(tier === "pro");
  });
});

// Owner, 13 Dec, the restated invariant:
// - A row is never absent because of its SCORE. Every drop after admission is gone (route displayOrdered, rankPool,
//   rankContinuation, the dashboard list); a zero-scoring row prints 0 and sorts last in its tier.
// - Personalisation MAY remove a row for a reason, and relevance is a reason: a signed-in reader with answers is entitled
//   to a feed that excludes jobs their own answers rule out. That is the feature, not a bug.
// - The entitlement promise is Free vs Pro: paying must never change which jobs you can see, so those two tiers must
//   return identical ids. Guest vs signed-in may differ, because a guest gave no answers for the gate to apply.
describe("A2 identical job ids: Free and Pro, and guest versus a signed-in reader with no answers", () => {
  const PUBLIC = ["title", "location", "postedAt", "firstSeenAt", "country", "type", "remote", "remoteScope", "category"];
  it.each(ROUTE_NAMES)("%s: same ids; guest vs Free differ only in salary, score, card label inputs and open-row identity; Pro shares every public field", async (route) => {
    const [g, f, p] = await Promise.all(TIERS.map(async (t) => byId((await ROUTES[route](t)).body)));
    expect(Object.keys(g).sort()).toEqual(ALL);
    expect(Object.keys(f).sort()).toEqual(ALL);
    expect(Object.keys(p).sort()).toEqual(ALL);
    // The entitlement promise: Free and Pro see the same jobs. Not the same fields - the fields are the product - but
    // the same ids, always.
    expect(ids((await ROUTES[route]("free")).body)).toEqual(ids((await ROUTES[route]("pro")).body));
    // And a signed-in reader with no answers sees exactly the guest list, because there is nothing to gate on.
    const { GET: getRoute } = await import(route === "search" ? "@/app/api/jobs/search/route" : "@/app/api/jobs/recommended/route");
    const qs = route === "search" ? "limit=10" : "pageSize=10";
    const noAnswersRes = await getRoute(req(`/api/jobs/${route}?${qs}`, "tok-free-noanswers"));
    expect(ids(await noAnswersRes.json())).toEqual(ids((await ROUTES[route]("guest")).body));
    const drop = (j: any, keys: string[]) => Object.fromEntries(Object.entries(j).filter(([k]) => !keys.includes(k)));
    // The allowance is every field that carries the score, not just its number: the revision now covers the answers the
    // score was computed over (13 Dec), and the breakdown is the same score's parts, so a signed-in reader's revision and
    // breakdown differ from a guest's by construction. Nothing outside the score may differ - the id set, and every
    // public field, is asserted below and above unchanged.
    // scoreBasis (13 Dec) is the same score's own provenance - it says whether the number was computed, absent or a
    // zero - so it belongs in the allowance by the rule above, not as a new exemption.
    // descriptionState joins the allowance (25 Dec 2026): it is the provenance of the score's own input - what the body
    // read came to - and it is only answered where that read ran. A guest's rows are not scored and are not hydrated
    // (search/route.ts gates the read on the entitlement), so their state is null while a signed-in reader's says what
    // was read; that difference is the score pipeline's, not a public field going missing. Everything else is still
    // compared field for field below, which is what this cell is for.
    const SCORE_KEYS = ["matchScore", "scoreRevision", "matchBreakdown", "scoreBasis", "descriptionState"];
    // Only readers whose cards can use these label inputs receive them. A null label input on a guest
    // row says nothing because the guest card has no label chain to feed.
    const LABEL_KEYS = route === "recommended" ? ["categorySource", "jobFunctionSection"] : [];
    // Owner, 16 Dec: on the recommended feed the Free reader's one open card carries identity a guest's row cannot,
    // so those keys are dropped for that row only - and the row is pinned to be exactly one and to be the open one.
    // Any Free body may carry identity on its open rows and nowhere else (owner, 19 Dec: five open per page one is the
    // rule on every route). `f` is the Free body here, so the allowance is simply its open rows.
    const openFreeIds = ALL.filter((id) => f[id].comp_masked === false);
    expect(openFreeIds, "the first five rows are open on page 1").toHaveLength(
      Math.min(OPEN_ROWS_PER_CATEGORY, Object.keys(f).length)
    );
    // 21 Dec: applyUrl joins the allowance. It is the employer's own destination, which is identity by another name -
    // a guest's row has none, and an open Free row now does (openRowHydrate.ts). It is allowed on the open rows only,
    // by the same rule as company and its domain, and nowhere else.
    const OPEN_KEYS = ["company", "companyId", "company_id", "companyDomain", "companyLogoUrl", "logoUrl", "logo_url", "comp_masked", "applyUrl", "applyDestination"];
    for (const id of ALL) {
      const allow = openFreeIds.includes(id) ? OPEN_KEYS : [];
      const keys = [...SALARY_KEYS, ...SCORE_KEYS, ...LABEL_KEYS, ...allow];
      const guest = drop(g[id], keys);
      if (route === "recommended") {
        // With the service key the guest omits all three inputs. Pin that difference before
        // comparing the remaining fields. Free and Pro both receive the same three keys.
        for (const key of [...LABEL_KEYS, "jobFunctionCategory"]) expect(g[id]).not.toHaveProperty(key);
        for (const job of [f[id], p[id]]) {
          expect(job).toMatchObject({ categorySource: null, jobFunctionSection: null, jobFunctionCategory: null });
        }
        expect(drop(f[id], keys)).toEqual({ ...guest, jobFunctionCategory: null });
      } else {
        expect(drop(f[id], keys)).toEqual(guest);
      }
      for (const k of PUBLIC) expect(p[id][k], `${route} ${id} ${k}`).toEqual(f[id][k]);
      expect(p[id].salary).toBe(f[id].salary);
    }
  });

  it("recommended: a guest on jobs_public receives an explicit null jobFunctionCategory and no other label inputs", async () => {
    // The service key belongs to the deployment. A guest without it reads jobs_public.
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    db.tables.jobs_public = db.tables.jobs;
    const { body } = await ROUTES.recommended("guest");
    expect(ids(body)).toEqual(ALL);
    for (const job of body.jobs) {
      expect(job).toHaveProperty("jobFunctionCategory", null);
      expect(job).not.toHaveProperty("categorySource");
      expect(job).not.toHaveProperty("jobFunctionSection");
    }
  });

  it.each(TIERS)("%s: search and recommended agree on salary, employer and group id for each job", async (tier) => {
    const [s, r] = [byId((await ROUTES.search(tier)).body), byId((await ROUTES.recommended(tier)).body)];
    // Owner, 16 Dec: on the recommended feed a Free reader's one open card names its employer where search masks it.
    // That row is pinned to be exactly one, and every other row and every other key still agrees with search.
    // The intent here is parity, not a count: search and recommended agree on every row, and the only rows allowed to
    // differ in employer are the open ones - pinned to the recommended page's own first rows, so opening a different
    // set fails here rather than passing on the number alone.
    // Both routes open five now, each by its own ranking of the same query, so the two open sets need not be the same
    // rows. What must still hold is parity everywhere else: a row open on neither route agrees on every key, and a row
    // open on both agrees too - the identity allowance is only for the row one route opens and the other masks.
    const openOnRecommended = tier === "free" ? ALL.filter((id) => r[id].comp_masked === false) : [];
    const openOnSearch = tier === "free" ? ALL.filter((id) => s[id].comp_masked === false) : [];
    if (tier === "free") {
      for (const [label, openIds, body] of [
        ["recommended", openOnRecommended, (await ROUTES.recommended(tier)).body],
        ["search", openOnSearch, (await ROUTES.search(tier)).body],
      ] as const) {
        expect(openIds, `the first five rows are open on page 1 (${label})`).toHaveLength(
          Math.min(OPEN_ROWS_PER_CATEGORY, Object.keys(r).length)
        );
        const order = (body.jobs as any[]).map((j: any) => j.id);
        expect(openIds).toEqual(order.slice(0, openIds.length));
      }
    }
    for (const id of ALL) for (const k of ["salary", "company", "companyId", "companyGroupId", "applyUrl"]) {
      const identity = k === "company" || k === "companyId";
      const openOnEither = openOnRecommended.includes(id) || openOnSearch.includes(id);
      if (tier === "free" && identity && openOnEither) {
        // An open row is where identity is allowed, and the two routes express it in their own shape: the recommended
        // route sends companyId, the search route the keyed companyGroupId. So for a row open on either route, compare
        // the employer NAME when both open it, and do not require the two id fields to match - neither route masks it.
        if (k === "company" && openOnRecommended.includes(id) && openOnSearch.includes(id)) {
          expect(r[id][k], `${tier} ${id} employer, open on both routes`).toEqual(s[id][k]);
        }
        continue;
      }
      // 21 Dec: an open row's apply destination comes from the route that opened it, and only the recommended route
      // selects apply_url so far - so a row open on EITHER route may differ on applyUrl alone, including a row both
      // routes open, because search still sends "" for its own open rows. Every other key still has to agree on every
      // row. DELETE this exception the day the search route selects apply_url too (its own PR): then both routes carry
      // a destination for their open rows and this comparison should hold unqualified for every row.
      if (tier === "free" && k === "applyUrl" && openOnEither) continue;
      expect(r[id][k], `${tier} ${id} ${k}`).toEqual(s[id][k]);
    }
  });
});

const CONSTRAINT_QS = { excludeTitle: "Platform", includeCompany: ["Acmeqxid Corp", "Borealqxid Corp"], excludeCompany: "Borealqxid Corp", datePosted: "24h" };
describe("A3 row 47: no employer identity reaches guest or Free bodies", () => {
  it.each(CELLS.filter(([, t]) => t !== "pro"))("%s / %s, plain and with every saved-feed param", async (route, tier) => {
    for (const qs of [{}, CONSTRAINT_QS]) {
      const body = (await ROUTES[route](tier, qs)).body;
      const open = (body.jobs ?? []).filter((j: any) => j.comp_masked === false);
      if (tier === "free") {
        // Owner, 19 Dec: the open rows are the only place an employer identity may appear on a Free body, on every
        // route. Pinned to the first five of the page, and the detector still runs over every other row - that is the
        // assertion this test exists for, so it is not relaxed to make the open rows pass.
        expect(open.length, "the first five rows are open on page 1").toBe(
          Math.min(OPEN_ROWS_PER_CATEGORY, (body.jobs ?? []).length)
        );
        expect(identityLeaks({ jobs: open }), "the open card is where the identity is allowed to appear").not.toEqual([]);
        expect(identityLeaks({ ...body, jobs: (body.jobs ?? []).filter((j: any) => j.comp_masked !== false) })).toEqual([]);
      } else {
        expect(identityLeaks(body)).toEqual([]);
      }
    }
  });
  it.each(ROUTE_NAMES)("Pro control on %s: the detector fires", async (route) => {
    expect(identityLeaks((await ROUTES[route]("pro")).body).length).toBeGreaterThan(0);
  });
});

describe("A4 saved-feed constraints are enforced for signed-in users (enforce build set)", () => {
  const SINGLE: Array<[string, Record<string, string | string[]>, string[]]> = [
    ["excludeTitle", { excludeTitle: "platform" }, [IDA, IDB]],
    ["excludeCompany", { excludeCompany: "ACMEQXID CORP" }, [IDB, IDC]],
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
      // Owner 9 Dec (reading B) and 13 Dec: an explicit datePosted relaxes as its own rung once the strict list is
      // exhausted, so the 48h-old row follows as a date-rung row. Both routes do that; where the row lands is what
      // differs, and each is asserted as the browser walks it.
      if (!_n.startsWith("datePosted")) {
        expect(ids(body)).toEqual([...want].sort());
        return;
      }
      // 20 Dec: DATE IS NOT A RUNG. A date filter the corpus cannot satisfy answers with the strict rows and nothing
      // else - the 48h-old row never arrives as a relaxed row, on either route, on any page the reader can reach.
      expect(ids(body)).toEqual([...want].sort());
      let seen = ids(body);
      let page = body;
      let hops = 0;
      while (page.hasNextPage && page.nextCursor && hops++ < 5) {
        const next = await ROUTES[route](tier, { ...qs, cursor: page.nextCursor });
        seen = seen.concat(ids(next.body));
        page = next.body;
      }
      expect(seen, `${route}: no page of a 24h filter carries the 48h-old row`).not.toContain(IDC);
      // And the ladder still has rungs, and still plans them for the filters that set them. Without this half a later
      // patch could empty the ladder and every assertion above would stay green: "the old row never arrives" is also
      // true when no row can ever arrive. This corpus gives every row the same job type, place and level, so a rung
      // that widens cannot be expressed at the route level here - the rung list itself is the honest second half.
      const { LADDER_RUNGS, planRungs } = await import("@/lib/jobs/relaxationLadder");
      expect(LADDER_RUNGS).not.toContain("date");
      expect(LADDER_RUNGS.length).toBeGreaterThan(0);
      expect(planRungs({ job_type: true, place: true })).toEqual(["job_type", "place"]);
    });

  it.each(ROUTE_NAMES.flatMap((route) => (["free", "pro"] as const).map((tier) => [route, tier] as const)))(
    "%s / %s: a 24h date filter never reaches an older row, and the rungs a card can show are still there (owner 9 Dec T6, 20 Dec)",
    async (route, tier) => {
      const { body } = await ROUTES[route](tier, { datePosted: "24h" });
      // Half one: no page of a 24h filter carries the 48h-old row, and nothing on the page claims a date relaxation.
      expect((body.jobs || []).some((j: any) => j.id === IDC)).toBe(false);
      // The recommended route labels each row with the rung it came from; search does not carry that field at all, so
      // the provenance half of this cell is the recommended route's own contract.
      if (route === "recommended") {
        for (const j of body.jobs) expect(j.tierProvenance.tier).toBe(0);
        for (const j of body.jobs) expect(j.tierProvenance.relaxations || []).not.toContain("date");
        let page = body;
        let hops = 0;
        while (page.hasNextPage && page.nextCursor && hops++ < 5) {
          page = (await ROUTES[route](tier, { datePosted: "24h", cursor: page.nextCursor })).body;
          expect((page.jobs || []).some((j: any) => j.id === IDC), "no continuation page carries it").toBe(false);
          for (const j of page.jobs) expect(j.tierProvenance.relaxations || []).not.toContain("date");
        }
      }
      // Half two: the ladder itself is alive, so "the old row never arrives" cannot be satisfied by turning relaxation
      // off. The rungs a card can show are still there, still planned, and `date` is the only one that left.
      const { LADDER_RUNGS, planRungs } = await import("@/lib/jobs/relaxationLadder");
      expect(LADDER_RUNGS).not.toContain("date");
      // A SET, not the sequence. Which relaxations exist is what this cell guards; the ladder's ORDER is asserted once,
      // in the planRungs expectation below, where a reader sees it as behaviour. Pinning the array here as well meant
      // this cell had to be edited every time a rung was added or moved - it went red on the work-model rung (25 Dec)
      // with the ladder behaving exactly as intended - and an edit forced by a correct change is how a real regression
      // gets waved through. An edit to this list is now deliberate: a rung was added or removed.
      expect([...LADDER_RUNGS].sort()).toEqual([
        "category",
        "experience",
        "job_function",
        "job_type",
        "other_countries",
        "place",
        "seniority",
        "work_model",
      ]);
      // Order, softest first, with the work model after place and before the reader's own category (24 Dec).
      expect(
        planRungs({ job_type: true, seniority: true, place: true, work_model: true, category: true, other_countries: true })
      ).toEqual(["job_type", "seniority", "place", "work_model", "category", "other_countries"]);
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
