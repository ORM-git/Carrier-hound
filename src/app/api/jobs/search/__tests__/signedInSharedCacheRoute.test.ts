/**
 * Task 10 (owner decision for #1152): signed-in shared cache of user-independent ranked rows, at route level.
 * Real GET /api/jobs/search, in-memory Supabase fake (tables, auth by token), in-memory Redis. No DB, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  jobReads: 0,
  redis: new Map<string, string>(),
  gets: 0,
  sets: 0,
  // This route's own rows cache, counted separately: the route now also reads the platform kill switch through the
  // same adapter under its own key (cm:flags:overrides:v1), which is a separate contract and not what "the cache made
  // no call" is about.
  rowsGets: 0,
  rowsSets: 0,
  fail: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    if (table === "jobs" || table === "jobs_public") db.jobReads++;
    const preds: Array<(r: any) => boolean> = [];
    let limit: number | null = null;
    let write = false;
    const orders: Array<{ col: string; asc: boolean }> = [];
    const run = () => {
      if (write) return { data: [], error: null, count: 0 };
      let rows = (db.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      for (const o of [...orders].reverse()) rows = [...rows].sort((a, b) => (a[o.col] === b[o.col] ? 0 : (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1)));
      const count = rows.length;
      if (limit != null) rows = rows.slice(0, limit);
      return { data: rows.map((r) => structuredClone(r)), error: null, count };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (res: any, rej: any) => Promise.resolve().then(run).then(res, rej);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        if (p === "select") return () => b;
        if (p === "insert" || p === "update" || p === "upsert" || p === "delete") return () => { write = true; return b; };
        if (p === "eq") return (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; };
        if (p === "in") return (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return b; };
        if (p === "or") return (e: string) => { preds.push((r) => matchesPostgrestOr(e, r)); return b; };
        if (p === "order") return (col: string, o?: { ascending?: boolean }) => { orders.push({ col, asc: o?.ascending !== false }); return b; };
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
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));
vi.mock("@/lib/cache/redis", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/redis")>()),
  getRedis: () => ({
    async get(k: string) { db.gets++; if (k.includes("sv-search-rows-v1")) db.rowsGets++; if (db.fail) throw new Error("down"); return db.redis.get(k) ?? null; },
    async set(k: string, v: string) { db.sets++; if (k.includes("sv-search-rows-v1")) db.rowsSets++; if (db.fail) throw new Error("down"); db.redis.set(k, v); return true; },
    async del() { return true; }, async incr() { return 1; }, isEnabled: () => true,
  }),
}));

import { GET as searchGET } from "@/app/api/jobs/search/route";
import { isRowsEntrySafe, PER_USER_FIELDS, SIGNED_IN_CACHE_FLAG } from "@/lib/cache/sharedResponseCache";
import { getFlagDefinition } from "@/lib/flags/flags";

const NOW = Date.now();
const iso = (h: number) => new Date(NOW - h * 3600e3).toISOString();
const job = (n: number, title: string, skills: string[]) => ({
  id: `0000000${n}-0000-4000-8000-00000000000${n}`, title, company: `Co ${n}`, company_id: `co-${n}`, location: "Remote", remote: true,
  is_remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", job_type: "full-time", category: "engineering",
  country: "United States", country_code: "US", verified: true, source_type: "greenhouse", source: "greenhouse", status: "active",
  is_active: true, role_category: "backend", top_keywords: [], posted_at: iso(n), created_at: iso(n), first_seen_at: iso(n),
  salary_min: 100000, salary_max: 150000, currency: "USD", salary_period: "yearly", salary_text: "$100k-$150k",
  description: `${title} working with ${skills.join(", ")}.`, skills, apply_url: `https://apply.example/${n}`, companies: null, logo_url: null,
});
const prefs = (user_id: string, roles: string[], skills: string[], extra: Record<string, unknown> = {}) => ({
  user_id, roles, skills, experience_level: "mid", remote_preference: "any", locations: [], employment_types: [], categories: ["engineering"], ...extra,
});
const TOKENS = { free1: "tok-free-1", free2: "tok-free-2", pro: "tok-pro" };

beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake", SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake", COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // Owner, 14 Dec: the number is the resume against the job, so each fixture reader needs a parsed resume to have one.
    NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
  });
  delete process.env[SIGNED_IN_CACHE_FLAG];
  delete process.env.RANKING_POOL_VERSION;
  delete process.env.SHARED_RESPONSE_CACHE_ENABLED;
  db.users = {
    [TOKENS.free1]: { id: "free-1", email: "f1@example.com", user_metadata: {} },
    [TOKENS.free2]: { id: "free-2", email: "f2@example.com", user_metadata: {} },
    [TOKENS.pro]: { id: "pro-1", email: "p@example.com", user_metadata: {} },
  };
  db.tables = {
    jobs: [job(1, "Backend Engineer", ["go", "postgres"]), job(2, "Product Designer", ["figma"]), job(3, "Data Engineer", ["python", "spark"])],
    jobs_public: [],
    subscriptions: [{ user_id: "pro-1", status: "active", plan_id: "monthly", current_period_end: new Date(NOW + 10 * 864e5).toISOString(), grace_period_end: null, created_at: iso(24) }],
    user_preferences: [
      prefs("free-1", ["Backend Engineer"], ["go", "postgres"]),
      prefs("free-2", ["Product Designer"], ["figma"], { salary_currency: "EUR" }),
      prefs("pro-1", ["Data Engineer"], ["python"]),
    ],
    job_descriptions: [],
    // One parsed resume per reader, each with its own skills and level, so the two Free users really do score
    // differently and the per-user recompute has something to recompute.
    onboarding_resume_profiles: [
      { user_id: "free-1", parse_status: "parsed", source_storage_path: "resumes/free-1.pdf", profile: { jobTitles: ["Backend Engineer"], skills: ["Go", "Postgres"], yearsOfExperience: 5, preferredRoles: ["Backend Engineer"] } },
      { user_id: "free-2", parse_status: "parsed", source_storage_path: "resumes/free-2.pdf", profile: { jobTitles: ["Product Designer"], skills: ["Figma"], yearsOfExperience: 3, preferredRoles: ["Product Designer"] } },
      { user_id: "pro-1", parse_status: "parsed", source_storage_path: "resumes/pro-1.pdf", profile: { jobTitles: ["Data Engineer"], skills: ["Python", "Spark"], yearsOfExperience: 6, preferredRoles: ["Data Engineer"] } },
    ],
    onboarding_resume_uploads: [
      { user_id: "free-1", storage_path: "resumes/free-1.pdf" },
      { user_id: "free-2", storage_path: "resumes/free-2.pdf" },
      { user_id: "pro-1", storage_path: "resumes/pro-1.pdf" },
    ],
  };
  Object.assign(db, { jobReads: 0, gets: 0, sets: 0, rowsGets: 0, rowsSets: 0, fail: false });
  db.redis.clear();
});
afterEach(() => vi.resetModules());

// pageSize matches the fixture's three rows: a short page is never stored (owner, 13 Dec: "list rukna nhi chyiye"),
// so a request for 10 rows over a 3-row fixture would test the short-page rule instead of the cache hit this suite is
// about. A full page keeps the subject intact.
const URL_ = "http://localhost/api/jobs/search?sortBy=newest&pageSize=3";
const call = async (token?: string, url = URL_) => {
  const res = await searchGET(new Request(url, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, text: await res.text(), timing: res.headers.get("server-timing") || "" };
};
const on = () => Object.assign(process.env, { [SIGNED_IN_CACHE_FLAG]: "true", RANKING_POOL_VERSION: "wave-1" });
const state = (timing: string) => (timing.match(/rowscache;dur=\d+;desc="([^"]*)"/) || [])[1];
const rowsKeys = () => Array.from(db.redis.keys()).filter((k) => k.includes("sv-search-rows-v1"));

describe("Task 10: flag", () => {
  it("registered OFF by default, switched off by an explicit false, server-only", () => {
    // `off_by_explicit_false` and not `strict_true`, because the registry requires every flag on SHIP_ON_FLAGS to be
    // killed by an explicit value rather than by an unrecognised one - and this flag ships on (28 Dec 2026).
    expect(getFlagDefinition(SIGNED_IN_CACHE_FLAG)).toMatchObject({ defaultEnabled: false, rule: "off_by_explicit_false", scope: "server" });
  });
  it("ships ON: unset is ON, because the flag is named in SHIP_ON_FLAGS (28 Dec 2026)", async () => {
    process.env.RANKING_POOL_VERSION = "wave-1";
    delete process.env[SIGNED_IN_CACHE_FLAG];
    // The flip is a reviewed deploy, not a Pages env edit: unset means the registry's SHIP_ON list decides, and this
    // flag is on it. The state is what says the cache was consulted at all - `skipped-flag-off` would mean it was not.
    expect(state((await call(TOKENS.pro)).timing)).not.toBe("skipped-flag-off");
    expect(db.rowsGets).toBeGreaterThan(0);
  });

  it("OFF on an explicit false, 0, off or no: zero cache calls, same bytes", async () => {
    process.env.RANKING_POOL_VERSION = "wave-1";
    process.env[SIGNED_IN_CACHE_FLAG] = "true";
    const base = { free: await call(TOKENS.free1), pro: await call(TOKENS.pro) };
    // `""` is deliberately not in this list: `getRuntimeEnv` trims and treats empty as absent, so an empty variable
    // reaches the flag as unset and follows the ship-on default. That is the boundary the route already had, and the
    // cell below pins it rather than leaving it to be rediscovered.
    for (const v of ["0", "false", "off", "no"]) {
      process.env[SIGNED_IN_CACHE_FLAG] = v;
      const b = [db.rowsGets, db.rowsSets];
      expect((await call(TOKENS.free1)).text).toBe(base.free.text);
      expect((await call(TOKENS.pro)).text).toBe(base.pro.text);
      // No rows-cache call at all while the kill switch is set: the assertion is a delta, because the ON calls above
      // legitimately touched the store.
      expect([db.rowsGets, db.rowsSets], `the cache was consulted with ${JSON.stringify(v)}`).toEqual(b);
    }
  });

  it("a value the registry does not recognise leaves the cache ON, so an operator who sets '1' has not stopped it", async () => {
    process.env.RANKING_POOL_VERSION = "wave-1";
    for (const v of ["1", "TRUE", "yes", "on"]) {
      process.env[SIGNED_IN_CACHE_FLAG] = v;
      // off_by_explicit_false, not strict_true: only false/0/off/no stop it. A cell that asserted the opposite shipped
      // one head ago, so this one pins the direction rather than leaving it to inference.
      expect(state((await call(TOKENS.pro)).timing), `the cache was off with ${JSON.stringify(v)}`).not.toBe("skipped-flag-off");
    }
  });

  it("an empty variable is unset at the runtime-env boundary, so it follows the ship-on default", async () => {
    process.env.RANKING_POOL_VERSION = "wave-1";
    process.env[SIGNED_IN_CACHE_FLAG] = "";
    expect(state((await call(TOKENS.pro)).timing)).not.toBe("skipped-flag-off");
  });
});

describe("Task 10: per-user fields are recomputed after the read", () => {
  it("Free user 2 hits user 1's entry, skips the jobs read, and gets exactly their own flag-OFF body", async () => {
    const off2 = await call(TOKENS.free2);
    on();
    await call(TOKENS.free1); // miss: fills the free entry
    expect(rowsKeys()).toHaveLength(1);
    const reads = db.jobReads;
    const hit2 = await call(TOKENS.free2);
    expect(db.jobReads).toBe(reads); // rows came from the cache
    expect(hit2.text).toBe(off2.text); // matchScore, currency etc. are user 2's own
    const s1 = JSON.parse((await call(TOKENS.free1)).text).jobs.map((j: any) => j.matchScore);
    const s2 = JSON.parse(hit2.text).jobs.map((j: any) => j.matchScore);
    expect(s1).not.toEqual(s2); // the two users really do score differently
  });

  it("stored entries contain no per-user field anywhere", async () => {
    on();
    await call(TOKENS.free1);
    await call(TOKENS.pro);
    for (const k of rowsKeys()) {
      const body = JSON.parse(JSON.parse(db.redis.get(k)!).body);
      expect(isRowsEntrySafe(body)).toBe(true);
      for (const f of PER_USER_FIELDS) expect(JSON.stringify(body)).not.toContain(`"${f}"`);
    }
  });

  it("the store refuses an entry carrying a per-user field (mutation guard)", () => {
    expect(isRowsEntrySafe({ rows: [{ id: "x", matchScore: 80 }], hasNextPage: false, nextCursor: null, approximateTotalCount: 1, totalCountScope: "matched", pageSize: 1 })).toBe(false);
    expect(isRowsEntrySafe({ rows: [{ id: "x", nested: { salary_display: "€1" } }], hasNextPage: false, nextCursor: null, approximateTotalCount: 1, totalCountScope: "matched", pageSize: 1 })).toBe(false);
    expect(isRowsEntrySafe({ rows: [{ id: "x" }], hasNextPage: false, nextCursor: null, approximateTotalCount: 1, totalCountScope: "matched", pageSize: 1 })).toBe(true);
  });
});

describe("Task 10: tier isolation (guest, free, pro never share)", () => {
  it("Free and Pro get separate entries; each body equals its own flag-OFF body", async () => {
    const offFree = await call(TOKENS.free1);
    const offPro = await call(TOKENS.pro);
    on();
    await call(TOKENS.free1);
    const reads = db.jobReads;
    const pro = await call(TOKENS.pro); // must miss: different tier
    expect(db.jobReads).toBeGreaterThan(reads);
    expect(pro.text).toBe(offPro.text);
    expect((await call(TOKENS.free1)).text).toBe(offFree.text);
    expect(rowsKeys().map((k) => k.match(/t-(\w+)/)![1]).sort()).toEqual(["free", "pro"]);
  });

  it("a guest never reads or writes the signed-in cache", async () => {
    on();
    await call(TOKENS.free1);
    const [g, s] = [db.gets, db.sets];
    await call();
    expect([db.gets, db.sets]).toEqual([g, s]);
  });
});

describe("Task 10: bypass and failure", () => {
  it("eligibility filtering active (user country list) bypasses the cache", async () => {
    db.tables.user_preferences[0] = prefs("free-1", ["Backend Engineer"], ["go"], { locations: ["India"], eligibility_filter: true });
    on();
    // The bypass this cell pins is the RESPONSE cache, and rowsGets/rowsSets are its instrument: `db.gets`/`db.sets`
    // count every Redis call, including the prepool cache's - which caches the reader's own entitlement and profile
    // (cm:prepool:*, 30 Dec 2026), not a response, and must keep working when a response cannot be reused. Counting the
    // whole adapter here made the cell assert something wider than its own name.
    const before = [db.rowsGets, db.rowsSets];
    await call(TOKENS.free1, `${URL_}&eligibility=on`);
    expect([db.rowsGets, db.rowsSets]).toEqual(before);
  });

  it("cache get/set failure: normal path, same body as OFF", async () => {
    const off = await call(TOKENS.free1);
    on();
    db.fail = true;
    const r = await call(TOKENS.free1);
    expect(r.status).toBe(200);
    expect(r.text).toBe(off.text);
  });

  it("no RANKING_POOL_VERSION: no cache call", async () => {
    process.env[SIGNED_IN_CACHE_FLAG] = "true";
    await call(TOKENS.free1);
    // Rows-cache calls only: the flag read is a different key and a different contract, and a rows key here still
    // fails this assertion.
    expect([db.rowsGets, db.rowsSets]).toEqual([0, 0]);
  });
});

// The mark (23 Dec). A cache that never hits and a cache whose writes all fail were the same observation from outside,
// which is how this survived a day of signed-in measurements. These cells pin the words, one per state.
describe("the rows cache says what it did (23 Dec)", () => {

  it("says skipped:flag-off when the kill switch is set, not a bare miss", async () => {
    process.env.RANKING_POOL_VERSION = "wave-1";
    process.env[SIGNED_IN_CACHE_FLAG] = "0";
    const res = await call(TOKENS.pro);
    expect(res.status).toBe(200);
    expect(state(res.timing)).toBe("skipped-flag-off");
  });

  it("says skipped:no-data-version when the pool version is unset", async () => {
    on();
    delete process.env.RANKING_POOL_VERSION;
    expect(state((await call(TOKENS.pro)).timing)).toBe("skipped-no-data-version");
  });

  it("says skipped:guest for a request with no session", async () => {
    on();
    expect(state((await call()).timing)).toBe("skipped-guest");
  });

  it("a preview deployment never shares an entry with production (28 Dec 2026)", async () => {
    on();
    delete process.env.CF_PAGES_BRANCH;
    expect(state((await call(TOKENS.free1)).timing)).toBe("miss-stored");
    // Same reader, same query, a preview build: it must miss the production entry rather than read it, and its own
    // entry must live under its own key.
    process.env.CF_PAGES_BRANCH = "row-999-preview";
    try {
      expect(state((await call(TOKENS.free1)).timing)).toBe("miss-stored");
      expect(rowsKeys().length).toBeGreaterThan(1);
    } finally {
      delete process.env.CF_PAGES_BRANCH;
    }
  });

  it("a page whose verified order was dropped is not stored, and says so (28 Dec 2026)", async () => {
    on();
    process.env.SEARCH_SKIP_VERIFIED_FIRST_ENABLED = "true";
    try {
      const before = db.rowsSets;
      const res = await call(TOKENS.free1, "http://localhost/api/jobs/search?sortBy=match&pageSize=3&jobType=full-time");
      expect(res.status).toBe(200);
      // The strict verified-first read did not produce this page: it is date-ordered instead. Storing it would hand
      // that fallback page to every other reader of the same query for its whole 120 s life.
      expect(state(res.timing)).toBe("skipped-verified-order");
      expect(db.rowsSets, "a fallback page was written to the shared cache").toBe(before);
    } finally {
      delete process.env.SEARCH_SKIP_VERIFIED_FIRST_ENABLED;
    }
  });

  it("a page topped up with related titles is not stored, and names that skip (29 Dec 2026)", async () => {
    on();
    db.tables.jobs = [job(1, "Photographer", ["camera"]), job(2, "Videographer", ["camera"]), job(3, "Photo Editor", ["camera"])];
    db.tables.jobs_public = db.tables.jobs;
    const before = db.rowsSets;
    const res = await call(TOKENS.free1, "http://localhost/api/jobs/search?sortBy=match&pageSize=2&q=photographer");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text).jobs.map((j: any) => j.title)).toEqual(["Photographer", "Videographer"]);
    expect(state(res.timing)).toBe("skipped-related-appended");
    expect(db.rowsSets, "a related-title page was written to the shared cache").toBe(before);
  });

  it("says miss-stored, then hit, and the hit still answers with rows", async () => {
    on();
    expect(state((await call(TOKENS.free1)).timing)).toBe("miss-stored");
    const hit = await call(TOKENS.free2);
    expect(state(hit.timing)).toBe("hit");
    expect(hit.status).toBe(200);
    expect(JSON.parse(hit.text).jobs.length).toBeGreaterThan(0);
  });

  // The case that started this: every write failing looked exactly like every key missing. The mark has to name it,
  // and the response must not change because of it.
  it("says store-failed when the write fails, and the answer is the one the reader would have got anyway", async () => {
    on();
    db.fail = true;
    const failed = await call(TOKENS.pro);
    db.fail = false;
    expect(failed.status).toBe(200);
    expect(state(failed.timing)).toBe("store-failed");
    const clean = await call(TOKENS.pro);
    expect(state(clean.timing)).toBe("miss-stored");
    expect(failed.text).toBe(clean.text);
  });
});
