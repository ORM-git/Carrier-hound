// The relaxation ladder in /api/jobs/search (owner, 13 Dec). The match sort - the default - goes to
// /api/jobs/recommended, which #2011 fixed; this pins the Newest sort, which used to end at the strict pool.
//
// The contract this file protects: the ladder is an ADDITION AFTER the page. The strict query, its ordering, its
// cursor and its count are untouched; only a page that came up short is filled from the rungs, in the order
// src/lib/jobs/relaxationLadder.ts declares, with every widened row saying which filter gave way.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, afterAll } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { decodeCursor, encodeCursor } from "@/lib/pagination/cursor";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, users: {} as Record<string, any>, queries: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    const run = () => {
      if (table.startsWith("jobs")) state.queries += 1;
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
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "gte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "not") return (c: string, op: string, v: string) => (preds.push((r) => !(op === "ilike" && String(r[c] ?? "").toLowerCase().includes(v.replace(/^%|%$/g, "").toLowerCase()))), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "limit") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => ({ data: { user: state.users[t] ?? null }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const NOW = Date.now();
const mk = (id: string, o: Record<string, unknown>) => ({
  id, title: "Backend Engineer", company: "Acme", location: "Bengaluru, India", category: "engineering",
  remote: false, remote_scope: "onsite", remote_eligibility: null, country_code: "IN", job_type: "full-time",
  verified: true, posted_at: new Date(NOW).toISOString(), created_at: new Date(NOW).toISOString(),
  apply_url: "", description: "", skills: [], top_keywords: [], company_id: "co_1", status: "active", is_active: true,
  salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null,
  companies: { name: "Acme", logo_url: null }, ...o,
});

const STRICT = mk("00000000-0000-4000-8000-000000000001", {});
const PART_TIME = mk("00000000-0000-4000-8000-000000000002", { job_type: "part-time", title: "Frontend Engineer" });
const SALES = mk("00000000-0000-4000-8000-000000000003", { category: "sales", title: "Account Executive" });
const WORLDWIDE = mk("00000000-0000-4000-8000-000000000004", {
  remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", country_code: "US", country: "US",
  location: "Remote", title: "Platform Engineer",
});

let search: (r: Request) => Promise<Response>;
const get = (qs: string) => search(new Request(`http://localhost/api/jobs/search?${qs}`, { headers: { Authorization: "Bearer tok-in" } }));
// No Authorization header: a guest. The owner's requirement is every category for every reader, and a guest whose
// category feed ends is the same bug as a signed-in reader's (owner, 13 Dec).
// A guest can no longer call this route (owner, 13 Dec: "login jaroori he"), so the guest-shaped cases run as a
// signed-in reader with eligibility off - the same reader, minus the filter that would narrow the ladder's own rows.
const getGuest = (qs: string) =>
  search(new Request(`http://localhost/api/jobs/search?${qs}&eligibility=off`, { headers: { Authorization: "Bearer tok-in" } }));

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
  process.env.TIER_CONTINUATION_ENABLED = "true";
  state.queries = 0;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
    jobs: [STRICT, PART_TIME, SALES, WORLDWIDE],
    jobs_public: [STRICT, PART_TIME, SALES, WORLDWIDE],
  };
});

const ids = (body: any) => (body.jobs || []).map((j: any) => j.id);

describe("the category holds until everything softer has opened", () => {
  it("category + job type + country: job type opens, then the category, then the country", async () => {
    // Owner, 15 Dec, wiring the category rung on this route: the category is the reader's own statement of what they
    // want, so it opens only after every softer filter has and only just before the country. Before this the category
    // could not open here at all, so a category search that ran out widened job type and country and never left the
    // category - the one thing he asked for on this route could not happen.
    const res = await get("category=engineering&jobType=full-time&country_code=IN&page=1&pageSize=10&sortBy=newest");
    const body = await res.json();
    expect(ids(body)).toEqual([STRICT.id, PART_TIME.id, SALES.id, WORLDWIDE.id]);
    expect(body.jobs.map((j: any) => j.tierProvenance.relaxations)).toEqual([[], ["job_type"], ["category"], ["other_countries"]]);
    // This fixture saves no answers, so no row here carries a number - measured, not assumed: all four rows
    // are unscored, the three strict ones included. That makes the old toBeNull() true for the wrong reason,
    // so it no longer stands as the guard for a relaxed row printing nothing. The relaxed-row rule is pinned
    // where answers exist: searchTail.test.ts, where a tail row must print the number the sort used.
    expect(body.jobs.every((j: any) => j.matchScore === null)).toBe(true);
    // Same vocabulary as /api/jobs/recommended: rungs in ladder order, reader-facing labels. The category is on the
    // list because the tail row names it: the summary is every reason a row on this page is here, and the tail row
    // stands on all three. A summary that named only the rungs would disagree with the card's own tooltip.
    expect(body.relaxed).toEqual({ rungs: ["job_type", "category", "other_countries"], labels: ["Job type", "Category", "Country"] });
    expect(res.headers.get("x-cm-relaxed")).toBe("job_type,category,other_countries");
  });

  it("an on-site row from another country never widens in (row 71 T7)", async () => {
    const onsite = mk("00000000-0000-4000-8000-000000000005", { country_code: "US", country: "US", location: "Austin, TX" });
    state.tables.jobs = [STRICT, PART_TIME, SALES, WORLDWIDE, onsite];
    state.tables.jobs_public = state.tables.jobs;
    const body = await (await get("category=engineering&jobType=full-time&country_code=IN&page=1&pageSize=10&sortBy=newest")).json();
    expect(ids(body)).not.toContain(onsite.id);
  });
});

describe("the category rung's position (owner, 15 Dec)", () => {
  it("opens only after place, and before country", async () => {
    // A page that needs all three: one strict row, then a place row, a category row and a country row. The order the
    // rows arrive in is the order the rungs gave way, which is the ladder's own order.
    const PUNE = mk("00000000-0000-4000-8000-000000000006", { location: "Pune, India", title: "Backend Engineer II" });
    state.tables.jobs = [STRICT, PUNE, SALES, WORLDWIDE];
    state.tables.jobs_public = state.tables.jobs;
    const body = await (await get("category=engineering&location=Bengaluru&country_code=IN&page=1&pageSize=10&sortBy=newest")).json();
    const byId = new Map((body.jobs as any[]).map((j: any) => [j.id, j.tierProvenance.relaxations]));
    expect(byId.get(STRICT.id)).toEqual([]);
    expect(byId.get(PUNE.id)).toEqual(["place"]);
    expect(byId.get(SALES.id)).toEqual(["category"]);
    expect(byId.get(WORLDWIDE.id)).toEqual(["other_countries"]);
    expect(body.relaxed).toEqual({ rungs: ["place", "category", "other_countries"], labels: ["Location", "Category", "Country"] });
  });

  it("never opens before the softer rungs the same reader set", async () => {
    // Job type and category both set: the job-type rung must give way first, and the category row may only follow it.
    const body = await (await get("category=engineering&jobType=full-time&page=1&pageSize=10&sortBy=newest")).json();
    const byId = new Map((body.jobs as any[]).map((j: any) => [j.id, j.tierProvenance.relaxations]));
    expect(byId.get(STRICT.id)).toEqual([]);
    expect(byId.get(PART_TIME.id)).toEqual(["job_type"]);
    expect(byId.get(SALES.id)).toEqual(["category"]);
    // And the work model is still not a rung: nothing here names it.
    expect(body.relaxed.rungs).not.toContain("work_model");
  });
});

describe("the date window is the first rung (salary is not one)", () => {
  it("a 4-day-old job appears on a 3-day page only through the date rung, and says so", async () => {
    // The case feedConstraintRoutes pins from the other side (owner, 13 Dec): with the ladder on, an out-of-window job
    // on a short page is correct behaviour - and it must arrive labelled as the date rung, not silently.
    const fresh = mk("00000000-0000-4000-8000-000000000010", { posted_at: new Date(NOW - 2 * 86_400_000).toISOString() });
    const stale = mk("00000000-0000-4000-8000-000000000011", { posted_at: new Date(NOW - 4 * 86_400_000).toISOString() });
    state.tables.jobs = [fresh, stale];
    state.tables.jobs_public = state.tables.jobs;

    const res = await get("category=engineering&datePosted=3d&page=1&pageSize=10&sortBy=newest");
    const body = await res.json();
    expect(ids(body)).toEqual([fresh.id, stale.id]);
    expect(body.jobs[0].tierProvenance.relaxations).toEqual([]);
    expect(body.jobs[1].tierProvenance).toEqual({ tier: 1, relaxations: ["date"] });
    expect(body.relaxed).toEqual({ rungs: ["date"], labels: ["Date posted"] });
    expect(res.headers.get("x-cm-relaxed")).toBe("date");
  });
});

describe("the occupation fields ride on the response, with jobs still first", () => {
  // Replaces the source-shape grep in occupationClassifier.test.ts, which matched the response object's exact
  // formatting and so reported the ladder's refactor as a regression. Same invariant, asserted on the route.
  afterEach(() => { delete process.env.OCCUPATION_CLASSIFIER_ENABLED; });

  it("flag ON: every row gains occupation, the page gains facets, and jobs stays the first key", async () => {
    process.env.OCCUPATION_CLASSIFIER_ENABLED = "true";
    const body = await (await getGuest("category=engineering&page=1&pageSize=10&sortBy=newest")).json();
    expect(Object.keys(body)[0]).toBe("jobs");
    expect(body.occupationFacets).toBeTruthy();
    expect(body.jobs[0].occupation).toMatchObject({ code: expect.anything() });
  });

  it("flag OFF: no facets, no occupation on a row - the payload is what it always was", async () => {
    const body = await (await getGuest("category=engineering&page=1&pageSize=10&sortBy=newest")).json();
    expect(Object.keys(body)[0]).toBe("jobs");
    expect(body.occupationFacets).toBeUndefined();
    expect(body.jobs.every((j: any) => j.occupation === undefined)).toBe(true);
  });
});

describe("the salary floor never relaxes itself (owner, 13 Dec)", () => {
  // The privacy matrix's own row: a stated 123,456 USD a year. A floor above it must hide it on every rung, and the
  // only way it appears is the reader asking for it.
  const BELOW = mk("00000000-0000-4000-8000-000000000020", {
    salary_min: 123456, salary_max: 150000, currency: "USD", salary_period: "yearly", title: "Data Engineer",
  });
  beforeEach(() => {
    state.tables.jobs = [BELOW];
    state.tables.jobs_public = [BELOW];
  });

  it("a floor keeps a stated-below-floor row out, and the page says the floor is what is left", async () => {
    const body = await (await getGuest("salaryMin=500000&category=engineering&page=1&pageSize=10&sortBy=newest")).json();
    expect(ids(body)).toEqual([]);
    // Nothing else could have widened: the floor is the one filter still applied, so the client can offer the control.
    expect(body.belowFloorAvailable).toBe(true);
    expect(body.relaxed).toBeUndefined();
  });

  it("belowFloor=1 is the reader's own ask: the row appears, and the card says why", async () => {
    const res = await getGuest("salaryMin=500000&belowFloor=1&category=engineering&page=1&pageSize=10&sortBy=newest");
    const body = await res.json();
    expect(ids(body)).toEqual([BELOW.id]);
    expect(body.jobs[0].tierProvenance).toEqual({ tier: 0, relaxations: ["salary"] });
    expect(body.relaxed).toEqual({ rungs: ["salary"], labels: ["Salary"] });
    expect(res.headers.get("x-cm-relaxed")).toBe("salary");
    // The control is what was just used; it is not offered again.
    expect(body.belowFloorAvailable).toBeUndefined();
  });

  it("belowFloor=1 without a floor changes nothing: there is nothing to lift", async () => {
    const body = await (await getGuest("belowFloor=1&category=engineering&page=1&pageSize=10&sortBy=newest")).json();
    expect(body.jobs.every((j: any) => j.tierProvenance?.relaxations?.includes("salary") !== true)).toBe(true);
  });
});

describe("every reader, not only the personalised ones", () => {
  it("a reader with only a category chip keeps the strict page until that category is exhausted, then the category itself opens, marked", async () => {
    // Owner, 15 Dec: the category is the last filter to give way, not a filter that never gives way. With nothing softer
    // set it is the only rung, so a page it cannot fill opens it - and the row that arrives says so, in the data and in
    // the response summary, exactly like every other rung. The reader's own rows still come first and unmarked.
    const body = await (await getGuest("category=engineering&page=1&pageSize=10&sortBy=newest")).json();
    expect(ids(body).slice().sort()).toEqual([STRICT.id, PART_TIME.id, SALES.id, WORLDWIDE.id].sort());
    const byId = new Map((body.jobs as any[]).map((j: any) => [j.id, j.tierProvenance]));
    expect(byId.get(STRICT.id)).toEqual({ tier: 0, relaxations: [] });
    expect(byId.get(SALES.id)).toEqual({ tier: 1, relaxations: ["category"] });
    expect(body.relaxed).toEqual({ rungs: ["category"], labels: ["Category"] });
    expect(body.jobs.every((j: any) => j.matchScore === null)).toBe(true);
  });
});

describe("a page that needed no widening is untouched", () => {
  it("a full strict page is byte-identical with the ladder on and off", async () => {
    state.tables.jobs = [STRICT, PART_TIME];
    state.tables.jobs_public = state.tables.jobs;
    const qs = "category=engineering&page=1&pageSize=2&sortBy=newest";

    process.env.TIER_CONTINUATION_ENABLED = "true";
    const on = await (await get(qs)).text();
    process.env.TIER_CONTINUATION_ENABLED = "false";
    const off = await (await get(qs)).text();

    expect(on).toBe(off);
    expect(JSON.parse(on).jobs.every((j: any) => j.tierProvenance === undefined)).toBe(true);
    expect(JSON.parse(on).relaxed).toBeUndefined();
  });
});

describe("the list continues instead of ending", () => {
  it("a page the strict pool cannot fill is filled from the rungs, and its cursor carries the rung it reached", async () => {
    state.tables.jobs = [STRICT, PART_TIME, SALES, WORLDWIDE];
    state.tables.jobs_public = state.tables.jobs;
    // Two rows is the whole page; the strict pool holds one. Before the ladder this page was one card and then the
    // end of the list - the photographed state.
    const body = await (await get("category=engineering&jobType=full-time&country_code=IN&page=1&pageSize=2&sortBy=newest")).json();
    expect(ids(body)).toEqual([STRICT.id, PART_TIME.id]);
    expect(body.jobs[1].tierProvenance).toEqual({ tier: 1, relaxations: ["job_type"] });
    expect(body.hasNextPage).toBe(true);
    // The next page continues in that row's rung, so it cannot silently fall back to the strict query.
    expect(decodeCursor(body.nextCursor)?.rung).toBe(1);
  });

  it("a cursor written before the ladder existed decodes as rung 0 and the page still answers", async () => {
    const legacy = encodeCursor(new Date(NOW - 1000).toISOString(), STRICT.id);
    // Exactly the shape every cursor already in a reader's browser has: two elements, no rung.
    expect(decodeCursor(legacy)?.rung).toBeUndefined();
    expect(decodeCursor(legacy)?.rung ?? 0).toBe(0);

    const res = await get(`category=engineering&jobType=full-time&country_code=IN&page=1&pageSize=2&sortBy=newest&cursor=${encodeURIComponent(legacy)}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.jobs)).toBe(true);
    expect(body.degraded).toBeUndefined();
  });
});
