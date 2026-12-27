import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

// The pool path is the one a reader with a resume takes. Its open-rows request (openFirstRowsForFreeReader) sits
// behind one identity read in getLiveJobs, and that read used to be a raw getSession: on a cold load it answers null
// while the cookie session exists, so the gate said "guest", the request was never fired at all, and the same null
// also dropped the free card's score. Measured on cmwalk1610, build 1618c5854024: every request to jobs_public, none
// to /api/jobs/*.
//
// The gate now reads through sessionAccessToken, the same helper the feed request uses: one read, one refresh when
// the read finds nothing. This pins both halves - the request fires, and it carries the bearer the refresh returned.

const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  refreshToken: null as string | null,
  sessionCalls: 0,
  refreshCalls: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    let range: [number, number] | null = null;
    let head = false;
    const run = () => {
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
        if (p === "insert" || p === "update" || p === "upsert" || p === "delete") return () => b;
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
      getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }),
      // The cold load: the cookie session exists, but this read answers null until a refresh restores it.
      getSession: async () => {
        db.sessionCalls += 1;
        return { data: { session: null }, error: null };
      },
      refreshSession: async () => {
        db.refreshCalls += 1;
        return { data: { session: db.refreshToken ? { access_token: db.refreshToken } : null }, error: null };
      },
    },
  };
  return { createClient: () => client, __client: client };
});
vi.mock("@/lib/jobs/recommendations", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    rankJobsByRecommendation: (rows: any[]) => rows.map((r) => ({ ...r, matchScore: undefined, _matchScore: 91 })),
  };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

const ID = "44444444-4444-4444-8444-444444444444";
const iso = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
const viewRow = {
  id: ID, title: "Backend Engineer", company: "Verified Employer", company_id: undefined, location: "",
  remote: true, is_remote: true, remote_scope: "worldwide", job_type: "full-time", category: "engineering",
  country_code: "DE", verified: true, source_type: "arbeitnow", status: "active", is_active: true,
  role_category: "backend", top_keywords: ["backend"], posted_at: iso(1), created_at: iso(1), first_seen_at: iso(1),
  description: null, skills: [], apply_url: null, companies: undefined, matchScore: 91,
};
const prefs = { roles: ["Backend Engineer"], experienceLevel: "mid", remotePreference: "any", locations: [], employmentTypes: [], categories: ["engineering"] } as any;

let searchRequests: Array<{ url: string; init: any }> = [];

beforeAll(async () => {
  await import("@/lib/jobs/service");
}, 60000);

beforeEach(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
    SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  db.refreshToken = "tok-free";
  db.sessionCalls = 0;
  db.refreshCalls = 0;
  db.tables = {
    jobs: [structuredClone(viewRow)],
    jobs_public: [structuredClone(viewRow)],
    subscriptions: [],
    user_preferences: [{
      user_id: "free-1", roles: ["Backend Engineer"], experience_level: "mid", remote_preference: "any",
      locations: [], employment_types: ["full-time"], categories: ["engineering"], preferred_skills: [],
    }],
    job_descriptions: [],
  };
  (globalThis as any).__mockSupabaseClient = ((await import("@supabase/supabase-js")) as any).__client;
  searchRequests = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input), "http://localhost");
    searchRequests.push({ url: url.pathname + url.search, init });
    if (url.pathname === "/api/jobs/search") {
      return new Response(JSON.stringify({
        jobs: [{ id: ID, comp_masked: false, company: "Zqxv Holdings", location: "Berlin", salary: "€60,000" }],
        totalCount: 1,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected fetch ${url.pathname}`);
  });
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.unstubAllGlobals();
});

describe("the pool path's identity gate", () => {
  it("a cold session read is recovered by one refresh, so the open-rows request fires with the bearer", async () => {
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ pageSize: 10, sortBy: "match", preferences: prefs });

    const open = searchRequests.filter((r) => r.url.startsWith("/api/jobs/search"));
    expect(open).toHaveLength(1);
    expect((open[0].init.headers as Record<string, string>).Authorization).toBe("Bearer tok-free");
    // The refresh is what recovered the read, not a second read of the same empty state.
    expect(db.refreshCalls).toBeGreaterThan(0);
    // And the row the server opened is merged onto the card the pool built.
    const row = res.jobs.find((j) => j.id === ID)!;
    expect(row.comp_masked).toBe(false);
    expect(row.company).toBe("Zqxv Holdings");
    expect(row.location).toBe("Berlin");
  });
});
