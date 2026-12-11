// Source visibility, combined with category / location / work-model OR filters, evaluated with PostgREST logic-tree
// semantics (the shared matcher the SQL-side fakes use) over the rows this suite has always used.
//
// This file used to replay recorded exchanges from a local PostgREST in front of Postgres. The routes now send a
// different request sequence (no count option, plus the corpus tail that follows the ranked pool), so those recordings
// no longer match and replaying them would test the old read shape rather than today's. Re-recording needs a local
// Postgres server and a PostgREST binary, which the re-record steps in fixtures/postgrest-source-visibility/README.md
// describe; until then this suite pins the same visibility outcomes through the shared evaluator instead.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: async (id: string) => ({ isPro: id.startsWith("aaaaaaaa") }) }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

const PRO_TOKEN = "pro-session-token";
const PRO_USER = { id: "aaaaaaaa-0000-4000-8000-000000000001", aud: "authenticated", role: "authenticated", user_metadata: {} };

const db = vi.hoisted(() => ({
  users: {} as Record<string, any>,
  tables: {} as Record<string, any[]>,
  queries: [] as Array<{ table: string; method: string; ors: string[] }>,
}));

vi.mock("@supabase/supabase-js", async () => {
  const { matchesPostgrestOr } = await import("@/lib/jobs/__tests__/postgrestLogicTree");
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const ors: string[] = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    let method = "select";
    const run = () => {
      db.queries.push({ table, method, ors: [...ors] });
      if (method !== "select") return { data: [], error: null, count: 0 };
      let rows = (db.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      for (const o of [...orders].reverse()) {
        rows = [...rows].sort((a, b) => {
          if (a[o.col] === b[o.col]) return 0;
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        });
      }
      const count = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      else if (limit != null) rows = rows.slice(0, limit);
      return { data: rows, error: null, count };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (res: any, rej: any) => Promise.resolve().then(run).then(res, rej);
        if (p === "maybeSingle" || p === "single") return async () => { const r = run(); return { data: r.data?.[0] ?? null, error: null }; };
        if (p === "insert" || p === "update" || p === "upsert" || p === "delete") return () => { method = String(p); return b; };
        if (p === "eq") return (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; };
        if (p === "neq") return (c: string, v: unknown) => { preds.push((r) => r[c] !== v); return b; };
        if (p === "in") return (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return b; };
        if (p === "is") return (c: string, v: unknown) => { preds.push((r) => (r[c] ?? null) === v); return b; };
        if (p === "or") return (e: string) => { ors.push(e); preds.push((r) => matchesPostgrestOr(e, r)); return b; };
        if (p === "not") return (c: string, op: string, v: any) => { preds.push((r) => matchesPostgrestOr(`${c}.not.${op}.${v}`, r)); return b; };
        if (p === "ilike") return (c: string, pat: string) => { const t = pat.replace(/^%|%$/g, "").toLowerCase(); preds.push((r) => String(r[c] ?? "").toLowerCase().includes(t)); return b; };
        if (p === "gte") return (c: string, v: any) => { preds.push((r) => r[c] != null && r[c] >= v); return b; };
        if (p === "lte") return (c: string, v: any) => { preds.push((r) => r[c] != null && r[c] <= v); return b; };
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
    rpc: async () => ({ data: null, error: { message: "no rpc in this fake" } }),
    auth: {
      getUser: async (token?: string) => ({ data: { user: db.users[token || ""] ?? null }, error: db.users[token || ""] ? null : { message: "no session" } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  };
  return { createClient: () => client };
});

const env = {
  NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_URL: "https://fake.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key", COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
  NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
};
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-25T00:00:00Z"));
  for (const k of [...Object.keys(env), "SUPABASE_SERVICE_ROLE_KEY"]) saved[k] = process.env[k];
  Object.assign(process.env, env);
}, 60000);

beforeEach(() => {
  vi.resetModules();
  db.users = { [PRO_TOKEN]: PRO_USER };
  db.queries = [];
  db.tables = { jobs: ROWS.map((r) => ({ ...r })), jobs_public: ROWS.map((r) => ({ ...r })), user_preferences: [], subscriptions: [] };
});

// Same rows the recorded fixture (fixtures/postgrest-source-visibility/schema.sql) seeds: 1xx provider rows,
// 2xx jobspy, 3xx NULL source_type; 109 is expired.
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Seed = { n: number; title: string; location: string; cc: string; remote: boolean; scope: string; category: string | null; source_type: string | null; status?: string };
const SEED: Seed[] = [
  { n: 101, title: "Machine Learning Engineer", location: "Bengaluru, India", cc: "IN", remote: false, scope: "onsite", category: "engineering", source_type: "greenhouse" },
  { n: 201, title: "Machine Learning Engineer", location: "Bengaluru, India", cc: "IN", remote: false, scope: "onsite", category: "engineering", source_type: "jobspy" },
  { n: 301, title: "AI Research Scientist", location: "Remote", cc: "US", remote: true, scope: "remote", category: "ai", source_type: null },
  { n: 202, title: "AI Platform Lead", location: "Remote", cc: "US", remote: true, scope: "remote", category: "ai", source_type: "jobspy" },
  { n: 102, title: "Data Analyst", location: "Pune (Hybrid)", cc: "IN", remote: false, scope: "hybrid", category: "data", source_type: "lever" },
  { n: 203, title: "Data Analyst", location: "Remote India", cc: "IN", remote: false, scope: "remote", category: "data", source_type: "jobspy" },
  { n: 103, title: "Senior Data Engineer", location: "Berlin, Germany", cc: "DE", remote: true, scope: "remote", category: "engineering", source_type: "arbeitnow" },
  { n: 104, title: "Analytics Manager", location: "Hyderabad, India", cc: "IN", remote: false, scope: "onsite", category: "operations", source_type: "adzuna" },
  { n: 302, title: "Backend Engineer", location: "Remote - US", cc: "US", remote: false, scope: "any", category: "engineering", source_type: null },
  { n: 204, title: "Backend Engineer", location: "Remote", cc: "US", remote: true, scope: "remote", category: "engineering", source_type: "jobspy" },
  { n: 105, title: "Frontend Developer", location: "Hybrid - London", cc: "GB", remote: false, scope: "hybrid", category: "engineering", source_type: "ashby" },
  { n: 106, title: "LLM Engineer", location: "Chennai, India", cc: "IN", remote: false, scope: "onsite", category: null, source_type: "workday" },
  { n: 205, title: "NLP Engineer", location: "Chennai, India", cc: "IN", remote: false, scope: "onsite", category: null, source_type: "jobspy" },
  { n: 107, title: "Product Designer", location: "Remote", cc: "US", remote: true, scope: "remote", category: "design", source_type: "lever" },
  { n: 303, title: "Sales Executive", location: "Mumbai, India", cc: "IN", remote: false, scope: "onsite", category: "sales", source_type: null },
  { n: 108, title: "Database Administrator", location: "Remote", cc: "US", remote: true, scope: "remote", category: "engineering", source_type: "smartrecruiters" },
  { n: 109, title: "Data Scientist", location: "Remote", cc: "US", remote: true, scope: "remote", category: "data", source_type: "greenhouse", status: "expired" },
];
const ROWS = SEED.map((s) => ({
  id: ID(s.n), company: s.n < 300 ? "Acme" : "Globex", company_id: s.n < 300 ? "c0000000-0000-4000-8000-000000000001" : "c0000000-0000-4000-8000-000000000002",
  companies: { name: s.n < 300 ? "Acme" : "Globex", logo_url: null },
  title: s.title, location: s.location, country_code: s.cc, remote: s.remote, is_remote: s.remote,
  remote_scope: s.scope, remote_eligibility: null, job_type: "full-time", category: s.category,
  source: s.source_type, source_type: s.source_type, status: s.status || "active", is_active: (s.status || "active") === "active",
  posted_at: `2026-11-24T${String(23 - (s.n % 24)).padStart(2, "0")}:00:00Z`, created_at: "2026-11-24T00:00:00Z",
  first_seen_at: "2026-11-24T00:00:00Z", description: "Fixture row", skills: ["TypeScript"],
  apply_url: `https://jobs.example/${s.n}`, verified: true, salary_min: null, salary_max: null,
}));

const JOBSPY = [201, 202, 203, 204, 205].map(ID);
const sorted = (ids: string[]) => [...ids].sort();
const idsOf = (body: any): string[] => (body.jobs || []).map((j: any) => j.id);
const call = async (route: string, url: string, token?: string) => {
  const { GET } = await import(route);
  const res: Response = await GET(new Request(`http://localhost${url}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json() };
};
const expectVisibility = (ids: string[], expected: number[]) => {
  expect(sorted(ids)).toEqual(sorted(expected.map(ID)));
  expect(ids.filter((id) => JOBSPY.includes(id))).toEqual([]);
};

describe("source visibility with the shared PostgREST evaluator", () => {
  it("two or= predicates are ANDed, and the evaluator agrees with the route's own reads", async () => {
    const AI = "category.eq.ai,title.ilike.%machine learning%,title.ilike.%llm%,title.ilike.%nlp%";
    const fromFake = ROWS.filter((r) => matchesPostgrestOr(AI, r) && matchesPostgrestOr(VISIBLE_SOURCE_FILTER, r) && r.status === "active");
    expect(sorted(fromFake.map((r) => r.id))).toEqual(sorted([101, 106, 301].map(ID)));
  });

  it("/api/jobs/search anon (jobs_public) + category=ai: NULL-source and provider rows kept, jobspy hidden", async () => {
    const { status, body } = await call("@/app/api/jobs/search/route", "/api/jobs/search?category=ai&pageSize=50");
    expect(status).toBe(200);
    expectVisibility(idsOf(body), [101, 106, 301]);
    expect(db.queries.filter((q) => q.table === "jobs_public").every((q) => q.ors.includes(VISIBLE_SOURCE_FILTER))).toBe(true);
  });

  it("/api/jobs/search service (jobs) + category=data + location=remote", async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-fake";
    const { body } = await call("@/app/api/jobs/search/route", "/api/jobs/search?category=data&location=remote&pageSize=50");
    expectVisibility(idsOf(body), [103, 108]);
    expect(body.totalCount).toBeNull();
    expect(db.queries.filter((q) => q.table === "jobs").every((q) => q.ors.includes(VISIBLE_SOURCE_FILTER))).toBe(true);
  });

  it("/api/jobs/search service + workModel=remote,hybrid (OR) keeps hybrid and NULL-source rows, hides jobspy", async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-fake";
    const { body } = await call("@/app/api/jobs/search/route", "/api/jobs/search?workModel=remote,hybrid&pageSize=50");
    expectVisibility(idsOf(body), [102, 103, 105, 107, 108, 301, 302]);
    expect(body.totalCount).toBeNull();
  });

  it("/api/jobs/search anon + remoteOnly=true", async () => {
    const { body } = await call("@/app/api/jobs/search/route", "/api/jobs/search?remoteOnly=true&pageSize=50");
    expectVisibility(idsOf(body), [103, 107, 108, 301]);
  });

  it("/api/jobs/recommended anon branch (jobs_public) + category=ai + location=remote", async () => {
    const { body } = await call("@/app/api/jobs/recommended/route", "/api/jobs/recommended?category=ai&location=remote&pageSize=100");
    expectVisibility(idsOf(body), [301]);
    expect(body.totalCount).toBeNull();
    expect(db.queries.filter((q) => q.table === "jobs_public").every((q) => q.ors.includes(VISIBLE_SOURCE_FILTER))).toBe(true);
  });

  it("/api/jobs/recommended service branch + Pro hydration + category=data + workModel=remote,hybrid", async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-fake";
    const { body } = await call("@/app/api/jobs/recommended/route", "/api/jobs/recommended?category=data&workModel=remote,hybrid&pageSize=100", PRO_TOKEN);
    expect(body.isPro).toBe(true);
    expectVisibility(idsOf(body), [102, 103, 108]);
    expect(body.totalCount).toBeNull();
    expect(body.jobs.every((j: any) => j.applyUrl)).toBe(true);
    expect(db.queries.filter((q) => q.table === "jobs").every((q) => q.ors.includes(VISIBLE_SOURCE_FILTER))).toBe(true);
  });
});
