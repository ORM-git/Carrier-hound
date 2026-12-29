import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

// Task 11: ?excludeSponsorshipNo=true drops only jobs whose posting STATES no sponsorship, behind
// SEARCH_SPONSORSHIP_FILTER_ENABLED (OFF). Real handler, in-memory Supabase fake that evaluates the
// sponsorship OR clause with SQL NULL semantics (`neq` is never true for NULL).

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, ors: [] as string[] }));

const AUTH = { Authorization: "Bearer tok-in" };

vi.mock("@supabase/supabase-js", () => {
  const STATUS_PATH = "work_authorization_requirements->sponsorship->>status";
  const status = (r: any) => r.work_authorization_requirements?.sponsorship?.status ?? null;
  const term = (r: any, t: string) => {
    const [op, ...rest] = t.slice(STATUS_PATH.length + 1).split(".");
    const v = status(r);
    if (op === "is" && rest[0] === "null") return v === null;
    if (op === "neq") return v !== null && v !== rest.join(".");
    if (op === "eq") return v !== null && v === rest.join(".");
    throw new Error(`unsupported term ${t}`);
  };
  function from(table: string) {
    const eqs: Array<[string, unknown]> = [];
    const sponsorOrs: string[] = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) =>
        eqs.every(([c, v]) => r[c] === v) &&
        sponsorOrs.every((clause) => clause.split(",").some((t) => term(r, t))));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (eqs.push([c, v]), b);
        if (prop === "or") return (clause: string) => {
          state.ors.push(clause);
          if (clause.includes(STATUS_PATH)) sponsorOrs.push(clause);
          return b;
        };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (token: string) => (token ? { data: { user: { id: "u-in" } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const now = new Date().toISOString();
const job = (n: number, sponsorship: unknown) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, title: `Engineer ${n}`, company: `Co ${n}`, location: "Remote",
  category: "engineering", remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time",
  verified: true, posted_at: now, created_at: now, apply_url: `https://co${n}.example/apply`, description: "x",
  skills: [], top_keywords: [], company_id: `co_${n}`, status: "active", is_active: true,
  companies: { name: `Co ${n}`, logo_url: null },
  work_authorization_requirements: sponsorship === undefined ? null
    : { version: "work-authorization-requirements-v1", sponsorship },
});
const STATED_NO = job(1, { status: "stated_no", quotes: ["We are unable to sponsor visas."], reason: null, ambiguous: false });
const UNSTATED = job(2, { status: null, quotes: [], reason: "not stated", ambiguous: false });
const AMBIGUOUS = job(3, { status: null, quotes: ["Sponsorship may be considered."], reason: "ambiguous", ambiguous: true });
const STATED_YES = job(4, { status: "stated_yes", quotes: ["Visa sponsorship is available."], reason: null, ambiguous: false });
const NEVER_EXTRACTED = job(5, undefined); // column NULL

let search: (r: Request) => Promise<Response>;
const FLAG = "SEARCH_SPONSORSHIP_FILTER_ENABLED";
const ids = async (q: string) => ((await (await search(new Request(`http://localhost/api/jobs/search${q}`, { headers: AUTH }))).json()).jobs as any[]).map((j) => j.id).sort();
const text = async (q: string) => (await search(new Request(`http://localhost/api/jobs/search${q}`, { headers: AUTH }))).text();

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);
beforeEach(() => {
  state.ors = [];
  state.tables = { jobs: [STATED_NO, UNSTATED, AMBIGUOUS, STATED_YES, NEVER_EXTRACTED].map((j) => ({ ...j })) };
});
afterEach(() => { delete process.env[FLAG]; });

const ALL = [STATED_NO, UNSTATED, AMBIGUOUS, STATED_YES, NEVER_EXTRACTED].map((j) => j.id).sort();
const KEPT = [UNSTATED, AMBIGUOUS, STATED_YES, NEVER_EXTRACTED].map((j) => j.id).sort();

describe("Task 11: sponsorship filter (API only)", () => {
  it("flag ON + param: stated_no excluded; unstated, ambiguous, yes and never-extracted kept", async () => {
    process.env[FLAG] = "true";
    expect(await ids("?excludeSponsorshipNo=true")).toEqual(KEPT);
  });

  it("flag ON without the param (or param not exactly 'true'): nothing excluded, no extra clause", async () => {
    process.env[FLAG] = "true";
    for (const q of ["", "?excludeSponsorshipNo=1", "?excludeSponsorshipNo=TRUE", "?excludeSponsorshipNo=false"]) {
      state.ors = [];
      expect(await ids(q)).toEqual(ALL);
      expect(state.ors.some((c) => c.includes("work_authorization_requirements"))).toBe(false);
    }
  });

  it("flag OFF (unset, '', TRUE, 1): the param is ignored and the body is byte-identical", async () => {
    const baseline = await text("");
    for (const v of [undefined, "", "TRUE", "1"]) {
      if (v === undefined) delete process.env[FLAG]; else process.env[FLAG] = v;
      state.ors = [];
      expect(await text("?excludeSponsorshipNo=true")).toBe(baseline);
      expect(state.ors.some((c) => c.includes("work_authorization_requirements"))).toBe(false);
    }
  });

  it("no UI or default sends the parameter (no client source mentions it)", async () => {
    const { execSync } = await import("node:child_process");
    const hits = execSync('git grep -l "excludeSponsorshipNo" -- src', { encoding: "utf8" }).trim().split("\n");
    // 29 Dec 2026: src/lib/jobs/filterParamGuard.ts now names the parameter too - it is in the guard's list of names
    // the routes read, which is what stops the new unknown-parameter 400 from refusing a filter the route honours.
    // The cell still means what it meant: no UI and no default send it, and the only sources that mention it are the
    // filter itself, its flag, its test, and that list of names.
    expect(hits.sort()).toEqual([
      "src/app/api/jobs/search/__tests__/sponsorshipFilter.test.ts",
      "src/lib/flags/flags.ts",
      "src/lib/jobs/filterParamGuard.ts",
      "src/lib/jobs/sponsorshipFilter.ts",
    ]);
  });
});
