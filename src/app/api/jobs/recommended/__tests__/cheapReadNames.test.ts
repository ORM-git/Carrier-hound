// The cheap backup read drops fourteen filters and named none of them: its rows said only "slow_search", and when the main
// reads failed at once they were marked as strict matches. Mocked Supabase only. Every job here is older than the last
// window of the windowed pool, so only the cheap read can answer. Every cell runs at the default budget.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ jobs: [] as any[], saved: [] as any[], hang: false, cheapReads: 0, cheapFailures: 0, faultyComparison: false }));

vi.mock("@supabase/supabase-js", () => {
  const read = (table: string) => {
    const keep: Array<(r: any) => boolean> = [];
    let window: [number, number] | null = null;
    let windowed = false;
    const answer = () => {
      if (!table.startsWith("jobs")) return { data: table === "subscriptions" ? [PRO] : table === "user_preferences" ? state.saved : [], error: null };
      if (window && window[1] - window[0] > 100) return { data: null, error: { message: "injected pool failure" } };
      if (window && !windowed && state.cheapReads++ < state.cheapFailures) return { data: null, error: { message: "injected cheap failure" } };
      const rows = state.jobs.filter((r) => keep.every((k) => k(r))).sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1));
      return { data: window ? rows.slice(window[0], window[1] + 1) : rows, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (ok: any, no: any) => {
          if (state.hang && window && (windowed || window[1] - window[0] > 100)) return new Promise(() => {});
          return Promise.resolve(answer()).then(ok, no);
        };
        if (p === "maybeSingle" || p === "single") return async () => ({ data: answer().data?.[0] ?? null, error: null });
        if (p === "eq") return (c: string, v: unknown) => (keep.push((r) => r[c] === v), b);
        if (p === "in") return (c: string, v: unknown[]) => (keep.push((r) => v.includes(r[c])), b);
        if (p === "or") return (e: string) => (keep.push((r) => matchesPostgrestOr(e, r)), b);
        if (p === "gte") return (c: string, v: any) => ((windowed = windowed || c === "posted_at"), keep.push((r) => r[c] >= v), b);
        if (p === "range") return (f: number, t: number) => ((window = [f, t]), b);
        return () => b;
      },
    });
    return b;
  };
  return { createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u1@example.invalid" } }, error: null }) },
    from: read,
    rpc: () => read("jobs"),
  }) };
});
vi.mock("@/lib/jobs/degradedRowMarking", async (original) => {
  const real = await original<typeof import("@/lib/jobs/degradedRowMarking")>();
  const broken = { from: () => { throw new Error("injected comparison fault"); } };
  return { ...real, clausesOf: (build: (db: any) => unknown) => (state.faultyComparison ? (build(broken), []) : real.clausesOf(build)) };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const PRO = { user_id: "u1", status: "active", plan_id: "monthly", current_period_end: new Date(Date.now() + 9e8).toISOString(), grace_period_end: null, created_at: new Date().toISOString() };

const hour = 3600e3;
const job = (id: string, age: number, o: Record<string, unknown>) => ({
  id, title: "Frontend Developer", company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: true, remote_scope: "remote",
  source_type: "ats", source: "ats", status: "active", is_active: true, posted_at: new Date(Date.now() - age * hour).toISOString(), created_at: new Date(Date.now() - age * hour).toISOString(), ...o,
});
const JOBS = [1, 2, 3, 4, 5, 6].map((n) => job(`in-${n}`, 400 + n, { location: "Bengaluru, India", country_code: "IN", country: "IN", job_type: "full-time", experience_years_min: 0, experience_years_max: 1 }));

let GET: (r: Request) => Promise<Response>;
const ask = async (qs = "", pageSize = 5) => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=${pageSize}${qs}`, { headers: { Authorization: "Bearer t" } }));
  const body = await res.json();
  return {
    status: res.status, ids: (body.jobs ?? []).map((j: any) => j.id), relaxed: body.relaxed, header: res.headers.get("x-cm-relaxed"),
    rows: (body.jobs ?? []).map((j: any) => j.tierProvenance),
  };
};

beforeAll(async () => {
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);
beforeEach(() => {
  for (const [k, v] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "fake", COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true", EXPERIENCE_BANDS_ENABLED: "true", CM_INDUSTRY_FILTER_RPC: "1", PREFERENCE_EXCLUSIONS_ENABLED: "true",
  })) vi.stubEnv(k, v);
  vi.stubEnv("RECOMMENDED_QUERY_BUDGET_MS", undefined);
  Object.assign(state, { jobs: JOBS, saved: [], hang: false, cheapReads: 0, cheapFailures: 0, faultyComparison: false });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const FIVE = ["in-1", "in-2", "in-3", "in-4", "in-5"];

describe("the cheap backup read names each filter it dropped", () => {
  it("when the main reads fail at once on a short list, no remote row is a strict match for On-site", async () => {
    const page = await ask("&workModel=onsite", 25);
    expect(page.ids).toHaveLength(6);
    expect(page.rows).toEqual(page.ids.map(() => ({ tier: 1, relaxations: ["slow_search", "work_model"] })));
    expect(page.header).toBe("work_model,slow_search");
  });

  it("when the main reads hang, its remote rows name the work model", async () => {
    state.hang = true;
    const page = await ask("&workModel=onsite");
    expect(page.ids).toEqual(FIVE);
    expect(page.rows).toEqual(FIVE.map(() => ({ tier: 1, relaxations: ["slow_search", "work_model"] })));
  }, 20000);

  it.each([
    ["level", "&level=senior", "seniority", "Level"],
    ["the title-based experience", "&experience=senior", "seniority", "Level"],
    ["the remote-only switch", "&remoteOnly=true", "work_model", "Work model"],
    ["date posted", "&datePosted=24h", "date", "Date posted"],
    ["required years", "&yearsMin=8", "required_years", "Required years"],
    ["search words", "&q=nurse", "search", "Search words"],
    ["source type", "&sourceType=direct", "source_type", "Source type"],
    ["a company", "&company=Acme", "company", "Company"],
    ["included companies", "&includeCompany=Acme", "included_companies", "Included companies"],
    ["excluded companies", "&excludeCompany=Co%20in-1", "excluded_companies", "Excluded companies"],
    ["excluded title words", "&excludeTitle=Frontend", "excluded_titles", "Excluded title words"],
    ["industry", `&industriesInclude=${encodeURIComponent('["cybersecurity"]')}`, "industry", "Industry"],
    ["job exclusions", "&excludeStaffing=true", "job_exclusions", "Job exclusions"],
  ])("%s", async (_what, qs, name, label) => {
    const page = await ask(qs);
    expect(page.ids).toEqual(FIVE);
    expect(page.rows).toEqual(FIVE.map(() => ({ tier: 1, relaxations: ["slow_search", name] })));
    expect(new Set(page.header?.split(","))).toEqual(new Set(["slow_search", name]));
    expect(page.relaxed.labels).toContain(label);
  });

  it.each([
    ["job type", "&jobType=full-time"], ["category", "&category=engineering"], ["a city", "&location=Bengaluru"], ["the years band", "&yearsBands=0-1"],
    ["a country", "&country_code=IN"], ["salary", "&salaryMin=900000"],
  ])("does not name a filter it keeps: %s", async (_what, qs) => {
    const page = await ask(qs);
    expect(page.rows).toEqual(FIVE.map(() => ({ tier: 1, relaxations: ["slow_search"] })));
    expect(page.header).toBe("slow_search");
  });

  it("names every filter of one request, in one list", async () => {
    const page = await ask("&jobType=full-time&workModel=onsite&level=senior&datePosted=24h&q=nurse&yearsMin=8&excludeCompany=Acme");
    expect(new Set(page.rows[0].relaxations)).toEqual(new Set(["slow_search", "work_model", "seniority", "date", "search", "required_years", "excluded_companies"]));
    expect(new Set(page.relaxed.rungs)).toEqual(new Set(page.rows[0].relaxations));
  });

  it("a short list from a read that dropped nothing keeps its strict marks", async () => {
    const page = await ask("&jobType=full-time", 25);
    expect(page.rows).toEqual(page.ids.map(() => ({ tier: 0, relaxations: [] })));
    expect(page.header).toBe("none");
  });

  it("the second try after an error names them too", async () => {
    state.cheapFailures = 1;
    expect((await ask("&workModel=onsite")).rows).toEqual(FIVE.map(() => ({ tier: 1, relaxations: ["slow_search", "work_model"] })));
  });

  it("the try that is narrowed to the reader's saved country names them too", async () => {
    state.saved = [{ user_id: "u1", roles: [], locations: ["India"], country: "India", country_code: "IN" }];
    state.jobs = [...[1, 2, 3, 4, 5, 6, 7].map((n) => job(`us-${n}`, 300 + n, { location: "Austin, TX", country_code: "US", country: "US", remote: false, remote_scope: "onsite" })), ...JOBS];
    const page = await ask("&datePosted=24h");
    expect(page.ids).toEqual(FIVE);
    expect(page.rows).toEqual(FIVE.map(() => ({ tier: 1, relaxations: ["slow_search", "date"] })));
  });

  it("where only the city gives way as well, the header names the city and the dropped filter", async () => {
    state.jobs = JOBS.map((j) => ({ ...j, location: "Mansfield, India" }));
    const page = await ask("&location=SF&workModel=onsite");
    expect(page.rows).toEqual(FIVE.map(() => ({ tier: 1, relaxations: ["slow_search", "work_model"] })));
    expect(page.header).toBe("location,work_model,slow_search");
  });

  it.each([["a full page", 5], ["a short list, the worse case", 25]])("a fault in the comparison costs no page and leaves no strict mark: %s", async (_what, pageSize) => {
    state.faultyComparison = true;
    const page = await ask("&workModel=onsite", pageSize);
    expect({ status: page.status, rows: page.ids.length }).toEqual({ status: 200, rows: Math.min(pageSize, 6) });
    expect(page.rows).toEqual(page.ids.map(() => ({ tier: 1, relaxations: ["slow_search"] })));
    expect(page.header).toBe("slow_search");
  });

  it("a row that says it is below the reader's salary floor keeps that reason", async () => {
    state.jobs = JOBS.map((j) => ({ ...j, salary_min: 100, salary_max: 200, currency: "USD", salary_period: "year" }));
    const page = await ask("&salaryMin=900000&belowFloor=1&workModel=onsite");
    expect(page.rows).toEqual(FIVE.map(() => ({ tier: 0, relaxations: ["salary"] })));
  });
});

// Row 591 (2 Jan 2027). A page shorter than a page is either the end of the rows or a read that was cut, and the notice
// says "Search is slow right now" for both. The route says which it is in the body; nothing shows it yet, because the
// words are an owner decision.
describe("a short page says whether it is the end or a cut read", () => {
  const read = async (pageSize: number) => {
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=${pageSize}`, { headers: { Authorization: "Bearer t" } }));
    return { status: res.status, body: await res.json() };
  };

  it("a short page nothing failed on is complete", async () => {
    // Three rows against a page of five: the pool read answers (its window stays under the fixture's failure threshold),
    // so nothing gave way and the short page is simply the end of the rows.
    state.jobs = JOBS.slice(0, 3);
    // A pool window under the fixture's failure threshold: this file's fake fails every wide main read on purpose, so a
    // page that nothing gave way on has to ask for a narrow one.
    vi.stubEnv("RECOMMENDED_POOL_ROWS", "5");
    const { status, body } = await read(5);
    expect(status).toBe(200);
    expect(body.jobs.length, "the fixture is shorter than a page").toBe(3);
    expect(body.pageCompleteness, "the end of the rows, not a cut").toBe("complete");
  }, 20000);

  it("a short page a backup answered with rows is still a cut", async () => {
    // The pool read does not answer and the cheap recent read fills in - the case the sentence exists for. Its rows are
    // the newest rows ranked without the reader's answers, so the page is another page rather than a slow one, and the
    // short page is a cut however many rows the backup found.
    state.jobs = JOBS.slice(0, 3);
    state.hang = true;
    const res = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=5", { headers: { Authorization: "Bearer t" } }));
    const body = await res.json();
    expect(res.headers.get("x-cm-degraded"), "the backup composed this page").toBe("pool-timeout-fallback");
    expect(body.jobs.length, "the backup answered with rows, and the page is short").toBe(3);
    expect(body.pageCompleteness, "a fallback-composed page is a cut, not the end").toBe("cut");
  }, 20000);

  it("a full page says nothing about what comes after it", async () => {
    const { body } = await read(5);
    expect(body.jobs.length).toBe(5);
    expect(Object.prototype.hasOwnProperty.call(body, "pageCompleteness")).toBe(false);
  }, 20000);
});
