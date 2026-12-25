/**
 * The reader with a resume and NO user_preferences row (owner's account, 26 Dec 2026).
 *
 * That reader reached the pool with no country bound, so the read was the newest RECOMMENDED_POOL_SIZE rows
 * corpus-wide, scored against their resume: the rows that match them sit outside that window, and the page came
 * back as three cards all printed at the floor. The fix derives the ONE bound the profile states (its location)
 * and invents nothing else.
 *
 * Both cells must go red when the derivation is removed from route.ts.
 *
 * And one more, added the same night: the derivation must not fire when the preferences read did not answer. The claim
 * "a reader with preferences cannot enter this branch" was true of the code and false of the clock - the read is
 * budgeted, and a missed budget answers the same null a reader with no row does. That cell goes red when the guard is
 * removed, which is the property it exists for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
// Pro: skills are a paid scoring input, and the cell that matters is "a row carries a non-zero skill share".
vi.mock("@/lib/billing/serverEntitlement", () => {
  const pro = { isPro: true, status: "active", planName: "Pro", inGracePeriod: false };
  return { getServerEntitlementOrNull: async () => pro, getServerEntitlement: async () => pro };
});

const PAGE_SIZE = 25;

function jobRow(i: number, over: Record<string, unknown> = {}) {
  return {
    id: `job-${i}`, title: `Software Engineer ${i}`, company: `Company ${i}`, company_id: `co_${i}`,
    category: "engineering", remote: false, remote_scope: "onsite", remote_eligibility: null,
    job_type: "full-time", location: "Bengaluru, India", country_code: "IN", country: "India",
    salary_min: 1200000, salary_max: 1800000, currency: "INR", salary_period: "year", salary_text: "12-18 LPA",
    source_type: "direct", source: "direct", status: "active", is_active: true,
    posted_at: new Date().toISOString(), created_at: new Date().toISOString(),
    skills: ["react", "python"], description: "React and Python.", experience: "3-5 yrs", is_remote: false,
    ...over,
  };
}

function splitTop(clause: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of clause) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function matchTerm(row: any, term: string): boolean {
  const t = term.trim();
  if (t.startsWith("and(")) return splitTop(t.slice(4, -1)).every((x) => matchTerm(row, x));
  if (t.startsWith("or(")) return splitTop(t.slice(3, -1)).some((x) => matchTerm(row, x));
  const [col, op, ...rest] = t.split(".");
  const value = rest.join(".");
  const cell = row[col];
  if (op === "eq") return String(cell) === value;
  if (op === "neq") return cell != null && String(cell) !== value;
  if (op === "is") return value === "null" ? cell == null : String(cell) === value;
  if (op === "ilike") return String(cell ?? "").toLowerCase().includes(value.replace(/^%|%$/g, "").toLowerCase());
  if (op === "gte") return String(cell ?? "") >= value;
  if (op === "lte") return String(cell ?? "") <= value;
  if (op === "in") return value.replace(/^\(|\)$/g, "").split(",").some((v) => String(cell) === v);
  return true;
}

function makeClient(tables: Record<string, any[]>, hang: string[] = []) {
  const hangs = new Set(hang);
  const builderFor = (table: string) => {
    const preds: Array<(r: any) => boolean> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    const rows = () => {
      let data = [...(tables[table] ?? [])].filter((r) => preds.every((p) => p(r)));
      const count = data.length;
      if (range) data = data.slice(range[0], range[1] + 1);
      else if (limit !== null) data = data.slice(0, limit);
      return { data, count, error: null };
    };
    const methods: Record<string, (...args: any[]) => any> = {
      eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; },
      neq: (c: string, v: unknown) => { preds.push((r) => r[c] !== v); return b; },
      in: (c: string, vs: unknown[]) => { const set = new Set(vs); preds.push((r) => set.has(r[c])); return b; },
      ilike: (c: string, pattern: string) => { const term = pattern.replace(/^%|%$/g, "").toLowerCase(); preds.push((r) => String(r[c] ?? "").toLowerCase().includes(term)); return b; },
      gte: (c: string, v: any) => { preds.push((r) => String(r[c] ?? "") >= String(v)); return b; },
      lte: (c: string, v: any) => { preds.push((r) => String(r[c] ?? "") <= String(v)); return b; },
      or: (clause: string) => { const terms = splitTop(clause); preds.push((r) => terms.some((t) => matchTerm(r, t))); return b; },
      range: (from: number, to: number) => { range = [from, to]; return b; },
      limit: (n: number) => { limit = n; return b; },
      // A read that never answers, which is what a missed budget looks like from inside the route: `settleWithin`
      // hands back its fallback and the promise below stays pending for the rest of the request.
      maybeSingle: () => {
        if (hangs.has(table)) return new Promise(() => {});
        const r = rows(); return Promise.resolve({ data: r.data.length ? r.data[0] : null, count: r.count, error: null });
      },
      single: () => { const r = rows(); return Promise.resolve({ data: r.data.length ? r.data[0] : null, count: r.count, error: null }); },
    };
    const b: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "then") return (ok: any, bad: any) => Promise.resolve(rows()).then(ok, bad);
        if (methods[prop]) return methods[prop];
        return () => b;
      },
    });
    return b;
  };
  return {
    from: (table: string) => builderFor(table),
    rpc: () => builderFor("jobs"),
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1", email: "reader@example.com" } }, error: null }) },
  };
}

async function run(opts: { prefs: any[]; profile: any; jobs: any[]; hang?: string[] }) {
  (globalThis as any).__mockSupabaseClient = makeClient({
    jobs: opts.jobs,
    user_preferences: opts.prefs,
    candidate_profiles: [opts.profile],
    onboarding_resume_profiles: [],
    subscriptions: [],
  }, opts.hang);
  const { GET } = await import("@/app/api/jobs/recommended/route");
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?page=1&pageSize=${PAGE_SIZE}`, {
    headers: { Authorization: "Bearer test-token" },
  }));
  const body = await res.json();
  return { status: res.status, body, headers: res.headers };
}

const profile = (over: Record<string, unknown> = {}) => ({
  user_id: "u-1",
  skills: ["react", "python"],
  headline: "Full Stack Developer",
  location: "Bhubaneswar, Odisha",
  experience_json: [{ title: "Full Stack Developer", company: "Acme", years: 3 }],
  education_json: [],
  confirmed_at: new Date().toISOString(),
  ...over,
});

beforeEach(() => {
  // strict_true: the resume only reaches the answers when this is exactly "true", and the reader this file is about
  // has a resume and nothing else. Without it the route serves a page with no scores at all and the cells measure the
  // flag, not the fallback.
  process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_URL = "https://test.supabase.co";
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_URL;
  delete process.env.RECOMMENDED_PREPOOL_BUDGET_MS;
  delete process.env.RECOMMENDED_RETRY_BUDGET_MS;
});

describe("a reader with a resume and no preferences row", () => {
  const indian = Array.from({ length: 12 }, (_, i) => jobRow(i + 1, { title: "Full Stack Developer " + (i + 1) }));
  const american = Array.from({ length: 12 }, (_, i) => jobRow(100 + i, {
    title: "Registered Nurse " + (i + 1), category: "healthcare",
    location: "Austin, United States", country_code: "US", country: "United States", currency: "USD",
    skills: ["patient care"],
  }));

  it("is bounded by the country its profile states, and scores at least one row on skills", { timeout: 20000 }, async () => {
    const { status, body, headers } = await run({ prefs: [], profile: profile({ location: "India" }), jobs: [...indian, ...american] });

    expect(status).toBe(200);
    expect(body.jobs.length).toBeGreaterThan(0);
    expect((headers.get("server-timing") || "")).toContain('profilebound;desc="IN"');
    expect(body.jobs.some((j: any) => j.country === "US")).toBe(false);
    const shares = body.jobs.map((j: any) => (j.matchBreakdown?.shares?.skills ?? 0) as number);
    expect(Math.max(...shares)).toBeGreaterThan(0);
  });

  // The cell that makes this change safe for the readers who were never broken (26 Dec 2026). The claim the patch
  // rests on is "a reader WITH preferences cannot enter the branch", and until this cell nothing constructed that
  // reader - the property rested on reading the code. It is asserted twice over: the mark is absent, and the served
  // page is IDENTICAL whether the profile states India or the United States, so a branch that ever ran for a reader
  // with preferences would change the pool and fail here even if it forgot to stamp the mark.
  it("is untouched: no profilebound mark, and the profile's country changes nothing", { timeout: 20000 }, async () => {
    const prefs = [{
      user_id: "u-1", roles: ["Full Stack Developer"], experience_level: "mid", remote_preference: "any",
      locations: ["India"], employment_types: [], categories: ["engineering"], min_salary: null,
      salary_currency: null, onboarding_completed: true,
    }];
    const withUs = await run({ prefs, profile: profile({ location: "United States" }), jobs: [...indian, ...american] });
    const withIndia = await run({ prefs, profile: profile({ location: "India" }), jobs: [...indian, ...american] });

    expect(withUs.status).toBe(200);
    expect(withUs.headers.get("server-timing") || "").not.toContain("profilebound");
    const ids = (r: any) => r.body.jobs.map((j: any) => j.id);
    expect(ids(withUs), "the profile's country cannot move a reader who has preferences").toEqual(ids(withIndia));
  });

  // The guard, pinned (26 Dec 2026). The safety of the derivation rests on "a reader WITH preferences cannot enter the
  // branch", and that was true of the code and false of the clock: the preferences read is budgeted, and a read that
  // missed its budget answers the same null a reader with no row does. So a reader with a row could reach the branch on
  // a slow load and have the country their own row stated overwritten by one derived from their resume. The derivation
  // now waits for a settled answer; this cell drives the read that never answers and asserts the profile's country
  // still changes nothing. It goes red when the guard is removed - the branch then fires on the missed budget, stamps
  // `profilebound`, and the two runs below serve different pages.
  it("derives nothing when the preferences read never answers", { timeout: 20000 }, async () => {
    // The floors, not a shortcut: 200ms and 150ms are the smallest budgets these two readers allow, and the cell needs
    // the read to MISS them. Two runs, so keep each wait to a few hundred milliseconds.
    process.env.RECOMMENDED_PREPOOL_BUDGET_MS = "200";
    process.env.RECOMMENDED_RETRY_BUDGET_MS = "150";
    const prefs = [{
      user_id: "u-1", roles: ["Full Stack Developer"], experience_level: "mid", remote_preference: "any",
      locations: ["India"], employment_types: [], categories: ["engineering"], min_salary: null,
      salary_currency: null, onboarding_completed: true,
    }];
    const withUs = await run({ prefs, profile: profile({ location: "United States" }), jobs: [...indian, ...american], hang: ["user_preferences"] });
    const withIndia = await run({ prefs, profile: profile({ location: "India" }), jobs: [...indian, ...american], hang: ["user_preferences"] });

    expect(withUs.status).toBe(200);
    expect(withUs.headers.get("server-timing") || "", "a read that never answered is unknown, not absent").not.toContain("profilebound");
    const ids = (r: any) => r.body.jobs.map((j: any) => j.id);
    expect(ids(withUs), "the profile's country cannot move a reader whose preferences we never heard back about").toEqual(ids(withIndia));
  });

  // Not a guard on the branch: this reader states nothing, so the derivation has nothing to derive and this cell is
  // green either way. It pins the other half of the shape - a reader with no usable location still gets a page, not a
  // 503 - and it is described here as that and nothing more.
  it("still serves a page when the profile states nothing usable at all, rather than 503", { timeout: 20000 }, async () => {
    const { status, body } = await run({
      prefs: [],
      profile: profile({ location: null, headline: null, experience_json: [] }),
      jobs: [...indian, ...american],
    });

    expect(status).toBe(200);
    expect(body.jobs.length).toBeGreaterThan(0);
  });
});
