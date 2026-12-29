// Option A: /api/jobs/recommended continuation pool behind CONTINUATION_POOL_ENABLED (default off). Mocked Supabase only.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, afterAll } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { __setFeedNoCountForTests, feedNoCountEnabled } from "@/lib/jobs/feedNoCount";
import { isCompanyMarkRead } from "./jobsReadLabel";
import { signFeedTailCursor } from "@/lib/pagination/feedTailCursorSigning";
// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

afterEach(() => __setFeedNoCountForTests(null));

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, jobQueries: 0, poolQueries: 0, failJobsQueryNo: 0, poolDelayMs: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    // The open card's own by-id read of its company mark is not a pool query (owner, 16 Dec). It is counted in
    // jobQueries, which is what the failure-injection indices use, and excluded from poolQueries, which is the
    // assertion that still fails if the route ever issues a second real pool read.
    let isOpenCardRead = false;
    // Recognised by its select list, not by the builder method: since 19 Dec the mark read is `.in("id", [...])`, the
    // same method the page's by-id read uses (owner, 19 Dec 2026).
    const run = () => {
      if (table.startsWith("jobs")) {
        state.jobQueries += 1;
        if (!isOpenCardRead) state.poolQueries += 1;
        if (state.failJobsQueryNo === state.jobQueries) return { data: null, error: { message: "injected tier failure" } };
      }
      let data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      data.sort((a, b) => {
        for (const o of orders) {
          if (a[o.col] === b[o.col]) continue;
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      if (range) data = data.slice(range[0], range[1] + 1);
      return { data, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => {
          // A slow read is the pool: the test sets a delay and only a wide range pays it, so the page-sized cheap read
          // still answers at once while the pool loses its budget.
          const slow = state.poolDelayMs > 0 && range && range[1] - range[0] > 100;
          const go = slow ? new Promise((r) => setTimeout(r, state.poolDelayMs)).then(run) : Promise.resolve(run());
          return go.then(res, rej);
        };
        if (prop === "select") return (cols: string) => ((isOpenCardRead = isOpenCardRead || isCompanyMarkRead(cols)), b);
        if (prop === "eq") return (c: string, v: unknown) => ((isOpenCardRead = isOpenCardRead || c === "id"), preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => (t === "tok-free" ? { data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const DAY = 864e5;
const base = Date.now() - 5 * DAY;
const job = (id: string, o: Record<string, unknown>) => ({
  id, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  salary_min: 100000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$100k - $120k",
  source_type: "direct", source: "direct", status: "active", is_active: true, posted_at: new Date(base).toISOString(), created_at: new Date(base).toISOString(), ...o,
});
// Strict tier: frontend roles in India. "unknown" is the known job's twin with every requirement field unknown (row 50).
const KNOWN = job("t0-known", { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN" });
const UNKNOWN = job("t0-unknown", { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", job_type: null, salary_min: null, salary_max: null, salary_text: null, currency: null, salary_period: null, remote_scope: null, remote_eligibility: null });
const GEO = job("t1-us-frontend", { title: "Frontend Developer", location: "Austin, TX", country_code: "US", country: "US", posted_at: new Date(base + DAY).toISOString() });
const OCC = job("t2-in-sales", { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN" });
const OCC_US = job("t2-us-sales", { title: "Sales Manager", category: "sales", location: "Boston, MA", country_code: "US", country: "US" });

let GET: (r: Request) => Promise<Response>;
const call = async (qs = "", token: string | null = "tok-free") => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?x=1${qs}&pageSize=50`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json() };
};
const ids = (body: any) => body.jobs.map((j: any) => j.id);

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  delete process.env.CONTINUATION_POOL_ENABLED;
  // This file pins the continuation POOL. The ladder is off here so the two mechanisms cannot fill the same page.
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.jobQueries = 0;
  state.poolQueries = 0;
  state.failJobsQueryNo = 0;
  const jobs = [KNOWN, UNKNOWN, GEO, OCC, OCC_US];
  state.tables = {
    jobs, jobs_public: jobs, subscriptions: [],
    user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }],
  };
});
afterEach(() => { delete process.env.CONTINUATION_POOL_ENABLED; });

describe("flag off (default)", () => {
  it("matched list only, one pool query, body shape unchanged", async () => {
    const { body } = await call();
    expect(ids(body).sort()).toEqual(["t0-known", "t0-unknown"]);
    // One pool query, plus the open card's own by-id read of its mark (owner, 16 Dec). poolQueries is what still
    // fails if a second real pool read appears.
    expect(state.jobQueries).toBe(2);
    expect(state.poolQueries, "exactly one pool query").toBe(1);
    // The paging contract (QA live, 11 Dec): hasNextPage is present and boolean on every path. Nothing else is added.
    // referenceInstant joined the payload with #2126 (row 43 card-vs-detail); it is a clock, not a body-shape change.
    // appliedEligibility (#2181) is the eligibility filter's own report, present because this reader has a country;
    // it is not a continuation field. Everything the continuation pool could add is still absent.
    // `order` joins the shape on 22 Dec: every answer says which order its rows are in, so no consumer has to infer it.
    expect(Object.keys(body)).toEqual(["jobs", "order", "totalCount", "hasNextPage", "personalized", "isPro", "appliedEligibility", "page", "pageSize", "referenceInstant"]);
    expect(typeof body.hasNextPage).toBe("boolean");
  });
});

describe("flag on", () => {
  beforeEach(() => { process.env.CONTINUATION_POOL_ENABLED = "true"; });

  for (const [label, flag] of [["default", null], ["flag off", false]] as const) {
  it(`matched rows first, then the off-role rows the hard filters still allow; totalCount stays the matched count (${label})`, async () => {
    __setFeedNoCountForTests(flag);
    const { body } = await call();
    expect(ids(body).slice(0, 2).sort()).toEqual(["t0-known", "t0-unknown"]);
    expect(ids(body).slice(2)).toEqual(["t2-in-sales"]); // India sales; US rows stay out (saved country is a hard filter)
    expect(body.totalCount).toBe(feedNoCountEnabled() ? null : 2);
    expect(new Set(ids(body)).size).toBe(ids(body).length);
  });
}

  it("the list does not end at the last match: paging continues into the continuation without duplicates", async () => {
    const p1 = (await call("&pageSize=2&page=1")).body;
    const p2 = (await call("&pageSize=2&page=2")).body;
    expect(ids(p1).sort()).toEqual(["t0-known", "t0-unknown"]);
    expect(p1.hasNextPage).toBe(true);
    expect(ids(p2)).toEqual(["t2-in-sales"]);
    // A short page now says so with a boolean instead of omitting the field: undefined read as false in the client,
    // which is exactly the lie this contract removes.
    expect(p2.hasNextPage).toBe(false);
  });

  it("a failed continuation query serves the matched list", async () => {
    state.failJobsQueryNo = 2;
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(ids(body).sort()).toEqual(["t0-known", "t0-unknown"]);
  });

  it("continuation rows obey the per-company cap (3 in the first 30): a flood from one company is deferred behind the rest", async () => {
    const big = [1, 2, 3, 4, 5].map((n) => job(`big-${n}`, {
      title: "Account Executive", category: "sales", company_id: "co_big", company: "Big Co", location: "Mumbai, India", country_code: "IN", country: "IN",
      posted_at: new Date(base + 2 * DAY + n * 1000).toISOString(),
    }));
    const jobs = [KNOWN, UNKNOWN, OCC, ...big];
    state.tables.jobs = jobs; state.tables.jobs_public = jobs;
    const { body } = await call();
    const order = ids(body);
    expect(order.slice(0, 2).sort()).toEqual(["t0-known", "t0-unknown"]);
    const bigIdx = order.map((id: string, i: number) => (id.startsWith("big-") ? i : -1)).filter((i: number) => i >= 0);
    expect(bigIdx).toHaveLength(5);
    // Only 3 of Big Co sit before the other company's row; the other 2 are deferred behind it.
    const other = order.indexOf("t2-in-sales");
    expect(bigIdx.filter((i: number) => i < other)).toHaveLength(3);
    expect(bigIdx.filter((i: number) => i > other)).toHaveLength(2);
    expect(new Set(order).size).toBe(order.length);
  });
});

describe("flag off, explicit filter, underfilled gated list", () => {
  for (const [label, flag] of [["default", null], ["flag off", false]] as const) {
  it(`fills the page with the filter matches the role gate dropped, matched rows first (${label})`, async () => {
    __setFeedNoCountForTests(flag);
    const { body } = await call("&country_code=IN");
    expect(ids(body).slice(0, 2).sort()).toEqual(["t0-known", "t0-unknown"]);
    expect(ids(body)).toContain("t2-in-sales");
    expect(ids(body)).not.toContain("t1-us-frontend");
    expect(body.totalCount).toBe(feedNoCountEnabled() ? null : 2);
  });
}
});

describe("a location filter survives the pool timing out", () => {
  /* 21 Dec 2026, from twelve cold San Francisco reads on build 1145c67a5: eleven came back with 25 rows and one came
     back 503 `pool-timeout-empty`, which is the "Couldn't load jobs" panel. The difference was which budget expired
     first. When the REQUEST deadline wins, the deadline fallback answers, and it applies the reader's location to its
     query (`deadlineFallback.ts:355`). When the POOL budget wins, the route's cheap recent read runs
     (`route.ts:1664-1685`) - and that read carries no location predicate at all, so it returns the newest rows in the
     corpus, the JS location filter removes every one of them, and the deliberate "a degraded answer with no rows is a
     failure" check turns a filled pipeline into a 503. Same filter, opposite ends of the pipe. */
  it("serves the reader's own rows from the cheap read instead of the 503", async () => {
    const hour = 3600e3;
    const SF = (i: number) => job(`sf-${i}`, { title: `Frontend Developer ${i}`, location: "San Francisco, CA", country_code: "US", country: "US", posted_at: new Date(base - (i + 1) * hour).toISOString() });
    const NY = (i: number) => job(`ny-${i}`, { title: `Frontend Developer ${i}`, location: "New York, NY", country_code: "US", country: "US", posted_at: new Date(base + (i + 1) * hour).toISOString() });
    const rows = [...Array.from({ length: 60 }, (_, i) => NY(i)), ...Array.from({ length: 60 }, (_, i) => SF(i))];
    state.tables = {
      jobs: rows, jobs_public: rows, subscriptions: [],
      user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"] }],
    };
    // The pool read is slow and the reader's budget is short, which is the live shape: the pool loses its budget while
    // the cheap recent read, which is a small range, answers at once. A wide range is the pool; a page-sized one is not.
    // Past the whole request, not only past the pool's cap: a pool that answers at 4.5s is served now (row 187).
    state.poolDelayMs = 20000;
    try {
      const { status, body } = await call("&location=San%20Francisco");
      // On the code this cell was written against: 503 `pool-timeout-empty`, 0 rows - the "Couldn't load jobs" panel.
      expect(status, JSON.stringify({ degraded: body.degraded, jobs: body.jobs?.length })).toBe(200);
      expect(String(body.degraded)).toContain("pool-timeout");
      expect(body.jobs.length).toBeGreaterThan(0);
      expect(body.jobs.every((j: any) => /san francisco/i.test(String(j.location))), JSON.stringify(body.jobs.map((j: any) => j.location).slice(0, 5))).toBe(true);
    } finally {
      state.poolDelayMs = 0;
    }
  }, 15000);
});

describe("a salary floor survives the pool timing out", () => {
  /* 21 Dec 2026: the cheap recent read carried no salary predicate, so a reader whose floor excludes the newest rows
     got a page built from rows the floor then removed - a 503, or the near-empty page another lane measured on a Pro
     account carrying salaryMin=1200000. The pool applies the floor (route.ts:1234-1241) and so does the deadline
     fallback (deadlineFallback.ts:357); the cheap read was the only one of the three that did not. The fixture is
     deliberately half below the floor and newer, so an unfiltered read is visibly wrong rather than merely short.

     29 Dec 2026, main's option-2 ruling: the floor is the CONVERTED one. With SALARY_MIN_NORMALIZED_ENABLED off,
     applySalaryMin emits no floor clause at all, because comparing an INR figure and an hourly figure against a
     USD-yearly number cannot be made correct, and a guard that excluded the rows it could not convert would take the
     Indian corpus away from an Indian reader. So this describe now has one cell per mode: OFF is the decided
     behaviour (nothing is compared, the newest below-floor rows are served) and ON is the original claim (only rows
     at or above the floor can fill the page). The fixture's period is `yearly`, the value the column's CHECK allows;
     it was `year`, which no branch of the ON expression matches. */
  it("narrows nothing when normalisation is off, so the newest rows are served whatever their salary", async () => {
    const hour = 3600e3;
    const mk = (id: string, salary: number, ageHours: number) => job(id, {
      title: `Frontend Developer ${id}`,
      location: "Bengaluru, India", country_code: "IN", country: "IN",
      salary_min: salary, salary_max: salary + 20000, currency: "USD", salary_period: "yearly", salary_text: `$${salary}`,
      posted_at: new Date(base + ageHours * hour).toISOString(),
    });
    // The wrong rows outnumber the cheap read's window (pageSize 50, so range(0, 51) - 52 rows). With 40 of them the
    // read returned 40 wrong rows and 12 right ones, the JS filter removed the 40, and the page still filled - so the
    // cell stayed green with the floor removed from the read (row 532, measured by mutation). 60 wrong rows cannot fill
    // that window at all, so the page can only fill if the READ asked for the floor.
    const below = Array.from({ length: 60 }, (_, i) => mk(`low-${i}`, 50000, i + 100));     // newest, all below the floor
    const above = Array.from({ length: 40 }, (_, i) => mk(`high-${i}`, 150000, i + 1));     // older, all above it
    const rows = [...below, ...above];
    state.tables = {
      jobs: rows, jobs_public: rows, subscriptions: [],
      user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], locations: ["Bengaluru, India"] }],
    };
    state.poolDelayMs = 20000;
    try {
      const { status, body } = await call("&salaryMin=100000&salaryMinCurrency=USD");
      expect(status, JSON.stringify({ degraded: body.degraded, jobs: body.jobs?.length })).toBe(200);
      expect(body.jobs.length).toBeGreaterThan(0);
      const served = body.jobs.map((j: any) => j.id);
      // The decided behaviour: every row is kept because no row was compared. 60 of the newest rows are below the
      // floor and some of them are on the page - this is the half that reds if anyone re-adds a bare
      // `salary_min >= value` to the un-normalised path, which is the defect this file was written to catch.
      expect(served.filter((id: string) => id.startsWith("low-")).length, JSON.stringify(served.slice(0, 5))).toBeGreaterThan(0);
      // OPEN, morning question (not changed tonight): the response's own disclosure - x-cm-salary-floor: unapplied -
      // counts only rows the floor could not COMPARE (no salary, inferred period, unknown currency);
      // salaryFloorUnapplied returns false for a stated USD salary that is merely below the floor. So this page says
      // nothing about the floor having been ignored. "Should the salary filter say out loud that it could not compare"
      // is the owner's call, so this cell pins the rows, not the header.
    } finally {
      state.poolDelayMs = 0;
    }
  }, 15000);

  it("serves only rows at or above the reader's floor from the cheap read, with normalisation on", async () => {
    // The mode that converts. Set here rather than globally so the OFF cell above sees the real default.
    process.env.SALARY_MIN_NORMALIZED_ENABLED = "true";
    const hour = 3600e3;
    const mk = (id: string, salary: number, ageHours: number) => job(id, {
      title: `Frontend Developer ${id}`,
      location: "Bengaluru, India", country_code: "IN", country: "IN",
      salary_min: salary, salary_max: salary + 20000, currency: "USD", salary_period: "yearly", salary_text: `$${salary}`,
      posted_at: new Date(base + ageHours * hour).toISOString(),
    });
    // The wrong rows outnumber the cheap read's window (pageSize 50, so range(0, 51) - 52 rows). With 40 of them the
    // read returned 40 wrong rows and 12 right ones, the JS filter removed the 40, and the page still filled - so the
    // cell stayed green with the floor removed from the read (row 532, measured by mutation). 60 wrong rows cannot fill
    // that window at all, so the page can only fill if the READ asked for the floor.
    const below = Array.from({ length: 60 }, (_, i) => mk(`low-${i}`, 50000, i + 100));     // newest, all below the floor
    const above = Array.from({ length: 40 }, (_, i) => mk(`high-${i}`, 150000, i + 1));     // older, all above it
    const rows = [...below, ...above];
    state.tables = {
      jobs: rows, jobs_public: rows, subscriptions: [],
      user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], locations: ["Bengaluru, India"] }],
    };
    state.poolDelayMs = 20000;
    try {
      const { status, body } = await call("&salaryMin=100000&salaryMinCurrency=USD");
      expect(status, JSON.stringify({ degraded: body.degraded, jobs: body.jobs?.length })).toBe(200);
      expect(body.jobs.length).toBeGreaterThan(0);
      const served = body.jobs.map((j: any) => j.id);
      console.log("DEBUG degraded", body.degraded, "n", served.length);
      expect(served.filter((id: string) => id.startsWith("low-")), JSON.stringify(served.slice(0, 5))).toEqual([]);
      // And the page is filled from the rows the floor admits: the read has to carry the floor for this to be possible,
      // because the newest 60 rows are all below it. This is the half that fails when the clause is removed.
      expect(served.length, JSON.stringify(served.slice(0, 5))).toBeGreaterThanOrEqual(20);
      expect(served.every((id: string) => id.startsWith("high-")), JSON.stringify(served.slice(0, 5))).toBe(true);
    } finally {
      state.poolDelayMs = 0;
      delete process.env.SALARY_MIN_NORMALIZED_ENABLED;
    }
  }, 15000);
});

describe("a job-type filter survives the pool timing out", () => {
  /* 21 Dec 2026, live on build a0930edf8fd2: Chicago, country=US and jobType=full-time, pool hit its 4,134ms cap and the
     answer was pool-timeout-fallback with ONE row - from a city that normally serves 25. The cheap recent read carried
     no job-type predicate, so it returned every employment type and the JS authority removed the ones the reader did not
     ask for. Same defect as the location and salary cells above: the read that fills the page carries almost none of
     the reader's filters. The fixture puts the excluded type NEWEST, so an unfiltered read is visibly wrong. */
  it("serves only the reader's job types from the cheap read", async () => {
    const hour = 3600e3;
    const mk = (id: string, type: string, ageHours: number) => job(id, {
      title: `Frontend Developer ${id}`,
      location: "Chicago, IL", country_code: "US", country: "US",
      job_type: type, posted_at: new Date(base + ageHours * hour).toISOString(),
    });
    // 60 wrong rows against a 52-row read window (row 532): an unfiltered read cannot fill the page, so a green page
    // is evidence the READ carried the job type rather than evidence the JS filter removed what it fetched.
    const contract = Array.from({ length: 60 }, (_, i) => mk(`ctr-${i}`, "contract", i + 100));    // newest, wrong type
    const fullTime = Array.from({ length: 40 }, (_, i) => mk(`ft-${i}`, "full-time", i + 1));      // older, right type
    const rows = [...contract, ...fullTime];
    state.tables = {
      jobs: rows, jobs_public: rows, subscriptions: [],
      user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], locations: ["Chicago, IL"] }],
    };
    // Past the whole request, not only past the pool's cap (row 187): a pool that answers at 4.5s is SERVED, and with
    // it served none of these cells ever reaches the cheap read it names - the page they assert on was the pool's own
    // answer, which carries every filter, so removing the filter from the backup read changed nothing (row 532,
    // measured by mutation: served ids identical with the clause removed). The location cell above already waits 20s.
    state.poolDelayMs = 20000;
    try {
      const { status, body } = await call("&jobType=full-time");
      expect(status, JSON.stringify({ degraded: body.degraded, jobs: body.jobs?.length })).toBe(200);
      expect(body.jobs.length).toBeGreaterThan(0);
      const served = body.jobs.map((j: any) => j.id);
      expect(served.filter((id: string) => id.startsWith("ctr-")), JSON.stringify(served.slice(0, 5))).toEqual([]);
      expect(served.length, JSON.stringify(served.slice(0, 5))).toBeGreaterThanOrEqual(20);
      expect(served.every((id: string) => id.startsWith("ft-")), JSON.stringify(served.slice(0, 5))).toBe(true);
    } finally {
      state.poolDelayMs = 0;
    }
  }, 15000);
});

describe("a years band survives the pool timing out", () => {
  /* 25 Dec 2026, live on a Pro reader: yearsBands=0-1 at 25 rows answered 200 with degraded: pool-timeout-fallback and
     served rows stating 6+ and 5+. That reason is set from the route's own cheap read (route.ts buildCheapRecentQuery),
     not from cheapDegradedResponse - which only runs when the whole handler expires. The cheap read's plan carries
     category, salary, job type and location, and the band was not in it, so the band was never asked for, and the row
     said only `slow_search`, whose documented meaning is "no filter gave way". Same defect as the location, salary and
     job-type cells above, same seam: the pool read is delayed past its budget, the cheap read answers, and the served
     rows have to obey the band. The out-of-band rows are NEWEST, so an unbanded read is visibly wrong. */
  it("serves only rows whose stated range overlaps the band", async () => {
    const hour = 3600e3;
    const mk = (id: string, lo: number | null, hi: number | null, ageHours: number) => job(id, {
      title: `Frontend Developer ${id}`,
      location: "Bengaluru, India", country_code: "IN", country: "IN",
      experience_years_min: lo, experience_years_max: hi,
      posted_at: new Date(base + ageHours * hour).toISOString(),
    });
    // 60 out-of-band rows against a 52-row read window (row 532), for the same reason as the two cells above.
    const senior = Array.from({ length: 60 }, (_, i) => mk(`sen-${i}`, 6, null, i + 100)); // newest, states 6+: outside 0-1
    const junior = Array.from({ length: 40 }, (_, i) => mk(`jun-${i}`, 0, 1, i + 1));      // older, states 0-1
    const rows = [...senior, ...junior];
    state.tables = {
      jobs: rows, jobs_public: rows, subscriptions: [],
      user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], locations: ["Bengaluru, India"] }],
    };
    // Past the whole request, not only past the pool's cap (row 187): a pool that answers at 4.5s is SERVED, and with
    // it served none of these cells ever reaches the cheap read it names - the page they assert on was the pool's own
    // answer, which carries every filter, so removing the filter from the backup read changed nothing (row 532,
    // measured by mutation: served ids identical with the clause removed). The location cell above already waits 20s.
    state.poolDelayMs = 20000;
    try {
      const { status, body } = await call("&yearsBands=0-1");
      expect(status, JSON.stringify({ degraded: body.degraded, jobs: body.jobs?.length })).toBe(200);
      expect(body.jobs.length).toBeGreaterThan(0);
      // The assertion is on the rows' own stated range, not on a flag: a row that states 6+ was not asked for.
      const served = body.jobs.map((j: any) => j.id);
      expect(served.filter((id: string) => id.startsWith("sen-")), JSON.stringify(served.slice(0, 5))).toEqual([]);
      expect(served.length, JSON.stringify(served.slice(0, 5))).toBeGreaterThanOrEqual(20);
      expect(served.every((id: string) => id.startsWith("jun-")), JSON.stringify(served.slice(0, 5))).toBe(true);
    } finally {
      state.poolDelayMs = 0;
    }
  }, 15000);
});

describe("a row with no computed score carries no revision", () => {
  /* 21 Dec 2026: the route stamped scoreInputRevision unconditionally while matchScore comes from
     sharedDisplayScore, which returns null for a reader with no parsed resume. A pool-timeout row shipped
     "13.f.90a4be5f.a-1ddb7dcd" with matchScore: null on 20 Dec and cost a diagnosis two exchanges: the marks looked
     contradictory when they were only what that builder produces. The fallback was gated on the night of 20 Dec; this
     is the route's half. If the stamp ever comes back unconditional, "revision present" stops meaning "a score was
     computed" and every read of these marks is less trustworthy than it looks. */
  it("Free reader with no parsed resume: matchScore null means scoreRevision null too", async () => {
    const { body } = await call();
    expect(body.jobs.length).toBeGreaterThan(0);
    for (const j of body.jobs) {
      expect(j.matchScore, j.id).toBeNull();
      expect(j.scoreRevision, j.id).toBeNull();
    }
  });
});

describe("a page from the pool-timeout fallback is not the end of the list (row 444)", () => {
  /* 26 Dec 2026, live on buildId 6b27029c5bda: country_code=IN with jobType=full-time, level=senior and
     workModel=remote answered 200 in 4.75s with x-cm-degraded: pool-timeout-fallback and ONE row, no hasNextPage - and
     the identical URL seventeen seconds later served 25 rows with no degraded header. The pool read never answered, so
     a short page from it is not evidence that the list ended; before this change the walk ended there, which is a list
     presented as finished when it was the fallback.
     It is a CONTINUATION because that is the case the route can honestly answer: the client holds the cursor it sent,
     so hasNextPage true is a promise it can act on - the body carries no cursor of its own, which is the same shape the
     continuation timeout and a failed tail already answer with. A first page has no cursor to hand back - there the marker and the
     page's own notice are the notice, and minting a cursor from a fallback read is a separate question. */
  it("keeps the marker and does not call a short fallback page the end", async () => {
    const DAY = 86400e3;
    const anchor = job("t0-anchor", {
      title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN",
      remote: true, remote_scope: "remote", job_type: "full-time",
      posted_at: new Date(base + DAY).toISOString(), created_at: new Date(base + DAY).toISOString(),
    });
    const served = job("t0-served", {
      title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN",
      remote: true, remote_scope: "remote", job_type: "full-time",
    });
    state.tables = {
      jobs: [anchor, served], jobs_public: [anchor, served], subscriptions: [],
      user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], locations: ["Bengaluru, India"] }],
    };
    const cursor = await signFeedTailCursor({ at: anchor.posted_at as string, id: "t0-anchor" }, "test-secret");
    // Past the whole request, not only past the pool's cap: a pool that answers at 4.5s is served now (row 187).
    state.poolDelayMs = 4500;
    try {
      const { status, body } = await call(`&country=IN&jobType=full-time&workModel=remote&level=senior&cursor=${encodeURIComponent(cursor)}`);
      expect(body.degraded, `fixture must produce the fallback page, got ${body.degraded}`).toBe("pool-timeout-fallback");
      expect(status).toBe(200);
      // The fake answers the cheap read from a plain filter and does not apply the cursor keyset, so this asserts the row
      // is served rather than the page being exactly that row. What the row is about is the promise and the cursor.
      expect(ids(body), "the row the cheap read found is served").toContain("t0-served");
      expect(body.hasNextPage, "a short page from an unanswered read is not the end").toBe(true);
    } finally {
      state.poolDelayMs = 0;
    }
  }, 30000);
});
