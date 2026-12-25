/**
 * Feed order, owner 25 Dec 2026: "PAGE re-sort now, stored later". The feed ranks its pool on rows as the pool read
 * them, before the posting body is read; the body is read for the page and the card prints the number scored on it, so
 * a page could print a lower number above a higher one. These cells drive GET /api/jobs/recommended and require the
 * page to come out in the order of the numbers it prints, without crossing a tier.
 */
import { readFileSync } from "node:fs";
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


const NOW = Date.now();
const iso = (h: number) => new Date(NOW - h * 3600e3).toISOString();
const id = (i: number) => `${String(i).padStart(8, "0")}-bbbb-4bbb-8bbb-${String(i).padStart(12, "0")}`;
// Row 0 is newest and lists one of the reader's skills among four; its body adds nothing, so it scores the same read
// either way (48). Rows 1-5 list NO skills: as the pool reads them (column empty) they score 42; their bodies name the
// reader's skills and years, so the number they print is 77. The pool's order puts row 0 first (48 > 42); the printed
// numbers put it last (48 < 77).
const ROWS: Array<{ title: string; skills: string[]; body: string }> = [
  { title: "Senior QA Engineer", skills: ["TypeScript", "Java", "Selenium", "Ruby"], body: "Testing work." },
  ...[1, 2, 3, 4, 5].map((i) => ({ title: "Senior QA Engineer", skills: [] as string[], body: `Own Playwright suites in TypeScript and Node.js on PostgreSQL. Requirements: ${3 + i}+ years of experience.` })),
];
function seed() {
  const jobs = ROWS.map((r, i) => ({
    id: id(i), title: r.title, company: `Co ${i}`, company_id: `co-${i}`, company_slug: `co-${i}`,
    location: "Remote (Worldwide)", remote: true, is_remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide",
    job_type: "full-time", category: "engineering", country: "United States", country_code: "US",
    verified: true, source_type: "greenhouse", source: "greenhouse", status: "active", is_active: true, role_category: "qa",
    top_keywords: [], posted_at: iso(1 + i), created_at: iso(1 + i), first_seen_at: iso(1 + i), discovered_at: iso(1 + i), last_seen_at: iso(0),
    salary_text: null, salary_min: null, salary_max: null, currency: null, salary_period: null,
    apply_url: `https://jobs.co${i}.example/apply`, description: "", skills: r.skills,
    companies: { name: `Co ${i}`, logo_url: null, domain: `co${i}.example`, canonical_domain: `www.co${i}.example`, category: null },
  }));
  db.tables = {
    jobs, jobs_public: [], job_descriptions: ROWS.map((r, i) => ({ job_id: id(i), description_text: r.body })),
    subscriptions: [{ user_id: "pro-1", status: "active", plan_id: "monthly", current_period_end: new Date(NOW + 864e6).toISOString(), grace_period_end: null, created_at: iso(24) }],
    user_preferences: ["pro-1", "free-1"].map((user_id) => ({ user_id, roles: ["QA Engineer"], experience_level: "senior", remote_preference: "any", locations: [], employment_types: [], categories: ["engineering"] })),
    onboarding_resume_profiles: ["pro-1", "free-1"].map((user_id) => ({
      user_id, parse_status: "parsed", source_storage_path: `resumes/${user_id}.pdf`,
      profile: { jobTitles: ["Senior QA Engineer", "SDET"], skills: ["TypeScript", "Node.js", "Playwright", "PostgreSQL"], preferredRoles: ["QA Engineer"], education: [], yearsOfExperience: 9, location: null },
    })),
    onboarding_resume_uploads: ["pro-1", "free-1"].map((user_id) => ({ user_id, storage_path: `resumes/${user_id}.pdf` })),
  };
}
const feed = async (token: string) => {
  const { GET } = await import("@/app/api/jobs/recommended/route");
  const res = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=10", { headers: { authorization: `Bearer ${token}` } }));
  return { status: res.status, jobs: ((await res.json()).jobs || []) as any[] };
};

let client: any;
beforeAll(async () => { client = ((await import("@supabase/supabase-js")) as any).__client; }, 60000);
beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake", SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake", COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    NEXT_PUBLIC_BILLING_ENABLED: "true", NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  db.users = {
    "tok-pro": { id: "pro-1", email: "pro@example.com", user_metadata: {} },
    "tok-free": { id: "free-1", email: "free@example.com", user_metadata: {} },
  };
  db.sessionToken = null;
  seed();
  (globalThis as any).__mockSupabaseClient = client;
});
afterEach(() => { delete (globalThis as any).__mockSupabaseClient; vi.resetModules(); });

describe("the feed page goes out in the order of the numbers it prints", () => {
  it.each([["Pro", "tok-pro"], ["Free", "tok-free"]] as const)("%s: numbers never rise down the page within a tier, and the pool's first row is not first", async (_n, token) => {
    const { status, jobs } = await feed(token);
    expect(status).toBe(200);
    expect(jobs.length).toBe(ROWS.length);
    const printed = jobs.map((j) => j.matchScore);
    expect(printed.every((n) => typeof n === "number"), "every row scored").toBe(true);
    const tierOf = (j: any) => j.tierProvenance?.tier ?? 0;
    for (let k = 1; k < jobs.length; k++) {
      if (tierOf(jobs[k]) !== tierOf(jobs[k - 1])) continue;
      expect(printed[k], `row ${k} (${printed.join(", ")})`).toBeLessThanOrEqual(printed[k - 1]);
    }
    // The fixture's point: the row the pool put first prints less than rows the body raised, so it moves down.
    expect(jobs[0].id, `page order ${jobs.map((j) => j.id.slice(0, 8)).join(", ")}`).not.toBe(id(0));
  }, 60000);
});

describe("the re-sort moves rows within the page only: the next page is the page it would have been", () => {
  it("pageSize 3: page 1 and page 2 together serve every row once, and each page is in printed order", async () => {
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const get = async (q: string) => ((await (await GET(new Request(`http://localhost/api/jobs/recommended?${q}`, { headers: { authorization: "Bearer tok-pro" } }))).json()).jobs || []) as any[];
    const p1 = await get("page=1&pageSize=3");
    const p2 = await get("page=2&pageSize=3");
    const ids = [...p1, ...p2].map((j) => j.id);
    expect(new Set(ids).size, `served ${ids.join(", ")}`).toBe(ids.length);
    expect(new Set(ids)).toEqual(new Set(ROWS.map((_, i) => id(i))));
    for (const page of [p1, p2]) {
      for (let k = 1; k < page.length; k++) expect(page[k].matchScore).toBeLessThanOrEqual(page[k - 1].matchScore);
    }
  }, 60000);
});

describe("orderRunsByPrintedNumber", () => {
  it("sorts inside a run, never across one, and keeps ties and unscored rows in served order", async () => {
    const { orderRunsByPrintedNumber } = await import("@/lib/jobs/printedOrder");
    const rows = [
      { id: "a", run: "0", n: 40 }, { id: "b", run: "0", n: 70 }, { id: "c", run: "0", n: 70 }, { id: "d", run: "0", n: null },
      { id: "e", run: "1", n: 99 }, { id: "f", run: "1", n: 50 },
    ];
    const out = orderRunsByPrintedNumber(rows, (r) => r.run, (r) => r.n).map((r) => r.id);
    // b and c tie and keep their order; d has no number and stays last in its run; e (run 1) never lifts above run 0.
    expect(out).toEqual(["b", "c", "a", "d", "e", "f"]);
  });
});
