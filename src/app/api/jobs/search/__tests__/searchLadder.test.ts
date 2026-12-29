// The relaxation ladder in /api/jobs/search (owner, 13 Dec). The match sort - the default - goes to
// /api/jobs/recommended, which #2011 fixed; this pins the Newest sort, which used to end at the strict pool.
//
// The contract this file protects: the ladder is an ADDITION AFTER the page. The strict query, its ordering, its
// cursor and its count are untouched; only a page that came up short is filled from the rungs, in the order
// src/lib/jobs/relaxationLadder.ts declares, with every widened row saying which filter gave way.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, afterAll } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { decodeCursor, encodeCursor } from "@/lib/pagination/cursor";
import { LADDER_RUNGS, MAX_RUNGS_PER_PAGE, planRungs } from "@/lib/jobs/relaxationLadder";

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

// The walk fills the page from the rungs in ladder order (main, 20 Dec 2026), up to MAX_RUNGS_PER_PAGE of them. These
// walks are the reader's list seen whole: a page carries the strict rows and then the rows of the rungs it walked.
const walk = async (qs: string, max = 8) => {
  const pages: any[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < max; i++) {
    const body: any = await (await get(qs + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""))).json();
    pages.push(body);
    if (!body.nextCursor || !body.hasNextPage) break;
    cursor = body.nextCursor;
  }
  return pages;
};
// How many distinct relaxation sets share one page. Since the walk fills a page across rungs (main, 20 Dec 2026) this
// is bounded by MAX_RUNGS_PER_PAGE rather than by 1: a page may carry the strict rows and up to that many rungs' rows.
const distinctRungsOnPage = (b: any) =>
  new Set((b.jobs as any[]).map((j: any) => (j.tierProvenance?.relaxations ?? []).join("+")).filter(Boolean)).size;
const dedup = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) === i);

// Owner's report, 22 Dec 2026, via main: "Taxonomy ka nhi kaam kar rha he dhang se kuch output nhi araha he". The
// small-town read that produced it: a signed-in reader with work authorisation set searched Kohima, the strict read
// found one row, the eligibility predicate removed it, and the ladder was skipped by `!isEligibilityFilterActive`, so
// the page came back empty with no header - while a guest got 25 rows for the same query. Eligibility is a hard
// constraint and stays one; the place rung is what relaxes. These two cells are the difference.
describe("eligibility is hard, place still relaxes", () => {
  const US_ONSITE = mk("00000000-0000-4000-8000-0000000000a1", {
    title: "Site Reliability Engineer", location: "Austin, TX", country_code: "US", country: "US", remote: false,
    remote_scope: "onsite",
  });

  it("a reader with work authorisation set still gets the place rung for a small town", async () => {
    state.tables.user_preferences = [{ user_id: "u_in", locations: ["India"], eligibility_filter: true, salary_currency: null }];
    state.tables.jobs = [STRICT, PART_TIME, SALES, WORLDWIDE, US_ONSITE];
    state.tables.jobs_public = [STRICT, PART_TIME, SALES, WORLDWIDE, US_ONSITE];

    const res = await get("location=Kohima&pageSize=25");
    const body: any = await res.json();

    // Nothing in the fixture is in Kohima, so every row on this page came from a rung.
    expect(body.jobs.length).toBeGreaterThan(0);
    // And the response says which filter gave way, so the reader is not silently shown a wider set.
    expect(res.headers.get("x-cm-relaxed")).toContain("place");
    expect(body.jobs.every((j: any) => (j.tierProvenance?.relaxations ?? []).includes("place"))).toBe(true);
    expect(body.appliedEligibility?.countries).toContain("India");
  });

  it("a job the reader is not eligible for never arrives through the rung", async () => {
    state.tables.user_preferences = [{ user_id: "u_in", locations: ["India"], eligibility_filter: true, salary_currency: null }];
    state.tables.jobs = [STRICT, PART_TIME, SALES, WORLDWIDE, US_ONSITE];
    state.tables.jobs_public = [STRICT, PART_TIME, SALES, WORLDWIDE, US_ONSITE];

    const body: any = await (await get("location=Kohima&pageSize=25")).json();

    // The rung ran (the IN rows are here), and the US on-site row is not - asserted by id, not inferred from a count.
    expect(ids(body)).toContain(STRICT.id);
    expect(ids(body)).not.toContain(US_ONSITE.id);
  });
});

describe("the category holds until everything softer has opened", () => {
  it("category + job type + country: the walk fills one page in ladder order, not three batches", async () => {
    // Owner, 15 Dec wired the category rung on this route. Main, 20 Dec 2026: a short page is an end-of-list, so the
    // walk descends the rungs until the page is full or the rungs are exhausted - the four rows that used to arrive as
    // three batches now arrive together, in the ladder's own order, and the response names every rung it used.
    const qs = "category=engineering&jobType=full-time&country_code=IN&page=1&pageSize=10&sortBy=newest";
    const first = await get(qs);
    expect(first.headers.get("x-cm-relaxed")).toBe("job_type,category,other_countries");
    const firstBody = await first.json();
    expect(ids(firstBody)).toEqual([STRICT.id, PART_TIME.id, SALES.id, WORLDWIDE.id]);
    // One rung after another, each row standing on its own rung: the page is labelled with all three.
    expect((firstBody.jobs as any[]).map((j: any) => j.tierProvenance?.tier ?? 0)).toEqual([0, 1, 2, 3]);
    expect(firstBody.relaxed.rungs).toEqual(["job_type", "category", "other_countries"]);
    expect(distinctRungsOnPage(firstBody)).toBe(3);
    const pages = await walk(qs);
    // Nothing is served twice in the reader's list.
    expect(dedup(pages.flatMap((b) => ids(b)))).toEqual([STRICT.id, PART_TIME.id, SALES.id, WORLDWIDE.id]);
    // This fixture saves no answers, so no row here carries a number - measured, not assumed: all four rows are
    // unscored, the strict ones included. The relaxed-row rule is pinned where answers exist: searchTail.test.ts.
    expect(pages.every((b) => (b.jobs as any[]).every((j: any) => j.matchScore === null))).toBe(true);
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
  it("opens only after place, and before country, on the page the walk fills", async () => {
    // A page that needs all three: one strict row, then a place row, a category row and a country row. The walk
    // descends in the order the rungs give way, so the page carries them in the ladder's own order.
    const PUNE = mk("00000000-0000-4000-8000-000000000006", { location: "Pune, India", title: "Backend Engineer II" });
    state.tables.jobs = [STRICT, PUNE, SALES, WORLDWIDE];
    state.tables.jobs_public = state.tables.jobs;
    const pages = await walk("category=engineering&location=Bengaluru&country_code=IN&page=1&pageSize=10&sortBy=newest");
    expect(ids(pages[0])).toEqual([STRICT.id, PUNE.id, SALES.id, WORLDWIDE.id]);
    expect(pages[0].relaxed.rungs).toEqual(["place", "category", "other_countries"]);
    // The page carries exactly the rungs it walked, and never more than the cap allows.
    expect(distinctRungsOnPage(pages[0])).toBe(3);
    expect(distinctRungsOnPage(pages[0])).toBeLessThanOrEqual(MAX_RUNGS_PER_PAGE);
    // And no row is served twice: the walk partitions the rows.
    expect(dedup(pages.flatMap((b) => ids(b)))).toEqual([STRICT.id, PUNE.id, SALES.id, WORLDWIDE.id]);
  });

  it("never opens before the softer rungs the same reader set", async () => {
    // Job type and category both set: the job-type rung must give way first, and the category row may only follow it -
    // now on the page after, not on the same one.
    const pages = await walk("category=engineering&jobType=full-time&page=1&pageSize=10&sortBy=newest");
    // The job-type rung gives way first, and the category rung follows it on the same page - in that order, which is
    // the order the ladder declares.
    const rungOrder = pages.map((b) => b.relaxed?.rungs?.join("+") ?? "").filter(Boolean);
    expect(rungOrder[0]).toBe("job_type+category");
    expect(distinctRungsOnPage(pages[0])).toBeLessThanOrEqual(MAX_RUNGS_PER_PAGE);
    // And the work model is still not a rung: nothing here names it. The check keeps its full strength on every page
    // that served a row; only an empty page is exempt, because an empty page has no rows to name a rung for - and a
    // walk can now end on one, since the cursor continues below the oldest row the page served. Skipping the empty page
    // is a fact about empty pages, not a licence for a page with rows to omit the field: a page that served rows here
    // came from the ladder, so it must say which filters gave way.
    const pagesWithRows = pages.filter((b) => ids(b).length > 0);
    expect(pagesWithRows.length).toBeGreaterThan(0);
    for (const b of pagesWithRows) {
      expect(b.relaxed).toBeDefined();
      expect(b.relaxed.rungs).not.toContain("work_model");
    }
  });
});

describe("the date window is not a rung (main, 20 Dec 2026)", () => {
  // Date was the first rung and it was the one relaxation a card cannot reveal: a page of rows none of which was posted
  // in the window still looks like an answer to that window, and nothing on a card says otherwise. Every other rung
  // leaves the fact on the card - the job type, the place, the category - so a reader who looks can see the mismatch.
  // A filter whose violation is invisible does not relax: the page comes back short, honestly.

  it("a 4-day-old job does NOT appear on a 3-day page, and date is not named as relaxed", async () => {
    const fresh = mk("00000000-0000-4000-8000-000000000010", { posted_at: new Date(NOW - 2 * 86_400_000).toISOString() });
    const stale = mk("00000000-0000-4000-8000-000000000011", { posted_at: new Date(NOW - 4 * 86_400_000).toISOString() });
    state.tables.jobs = [fresh, stale];
    state.tables.jobs_public = state.tables.jobs;

    const res = await get("category=engineering&datePosted=3d&page=1&pageSize=10&sortBy=newest");
    const body = await res.json();
    // The out-of-window row is gone. Before this it arrived on page one wearing the date rung's label.
    expect(ids(body)).toEqual([fresh.id]);
    expect(ids(body)).not.toContain(stale.id);
    expect(body.jobs[0].tierProvenance?.relaxations ?? []).toEqual([]);
    // Nothing claims the date gave way, because nothing did.
    expect(body.relaxed?.rungs ?? []).not.toContain("date");
    expect(res.headers.get("x-cm-relaxed") ?? "").not.toContain("date");
  });

  it("a 24h filter with nothing behind it returns a short page that still promises the next", async () => {
    // The state this change is for: the reader asked for the last day and the pool has nothing in it. The page is short
    // and says so honestly - it does not fill from older rows, and it does not pretend the list has ended.
    const stale = mk("00000000-0000-4000-8000-000000000011", { posted_at: new Date(NOW - 4 * 86_400_000).toISOString() });
    state.tables.jobs = [stale];
    state.tables.jobs_public = state.tables.jobs;

    const body = await (await get("category=engineering&datePosted=24h&page=1&pageSize=10&sortBy=newest")).json();
    // Nothing exists inside the window, so the page holds nothing and the list ends at the window's own edge - the one
    // boundary the reader chose and can see. That is the honest answer, and it is not the "end of list while broader
    // jobs exist" state the owner rejected: nothing broader exists inside this window.
    expect(ids(body)).toEqual([]);
    expect(body.jobs.length).toBeLessThan(10);
    expect(ids(body)).not.toContain(stale.id);
    expect(body.relaxed?.rungs ?? []).not.toContain("date");
    expect(body.hasNextPage).toBe(false);
    expect(body.nextCursor ?? null).toBeNull();
  });

  it("the plan itself no longer contains date, so the rung cannot come back by accident", () => {
    // The cell that closes it: not "this route does not use it" but "the ladder does not contain it".
    expect(LADDER_RUNGS as readonly string[]).not.toContain("date");
    expect(planRungs({ date: true, job_type: true } as any)).toEqual(["job_type"]);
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
    // Every row, not the first one. This cell's own title is "every row gains occupation", and a page whose first row
    // carries an occupation while the rest do not would pass a jobs[0] assertion - the assertion was narrower than the
    // claim it was written for. The flag-OFF sibling below already reads every row; this is the same shape.
    expect(body.jobs.length).toBeGreaterThan(1);
    for (const j of body.jobs) expect(j.occupation).toMatchObject({ code: expect.anything() });
  });

  it("flag OFF: no facets, no occupation on a row - the payload is what it always was", async () => {
    const body = await (await getGuest("category=engineering&page=1&pageSize=10&sortBy=newest")).json();
    expect(Object.keys(body)[0]).toBe("jobs");
    expect(body.occupationFacets).toBeUndefined();
    expect(body.jobs.every((j: any) => j.occupation === undefined)).toBe(true);
  });
});

describe("the below-floor chip is decided in the same currency as the query (30 Dec 2026)", () => {
  // The query resolved the floor's currency from the request, then the saved profile, then the profile's country. The
  // marking resolved it AGAIN from the request alone. For a reader whose currency came from their profile the two
  // compared different numbers: which rows were served did not change, which rows were marked "Salary" did.
  const BELOW_INR = mk("00000000-0000-4000-8000-000000000030", {
    salary_min: 700000, salary_max: 800000, currency: "INR", salary_period: "yearly", title: "Backend Engineer",
  });
  const ABOVE_INR = mk("00000000-0000-4000-8000-000000000031", {
    salary_min: 900000, salary_max: 1000000, currency: "INR", salary_period: "yearly", title: "Backend Engineer",
  });
  const marked = (body: any) =>
    (body.jobs as any[]).filter((j) => j.tierProvenance?.relaxations?.includes("salary")).map((j) => j.id);

  beforeEach(() => {
    // The reader's floor currency lives on the profile, which is the case the defect needed: the request names none.
    state.tables.user_preferences = [
      { user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: "INR", country_code: "IN", min_salary: 840000 },
    ];
  });

  it("the chip uses the currency the floor was resolved in", async () => {
    state.tables.jobs = [BELOW_INR, ABOVE_INR];
    state.tables.jobs_public = [BELOW_INR, ABOVE_INR];
    const body = await (await getGuest("salaryMin=840000&belowFloor=1&category=engineering&page=1&pageSize=10&sortBy=newest")).json();
    // 840000 read as INR: the 700000 row is below it, the 900000 row is not.
    expect(marked(body)).toEqual([BELOW_INR.id]);
  });

  it("a row that is only below when the floor is read as dollars is not marked", async () => {
    state.tables.jobs = [ABOVE_INR];
    state.tables.jobs_public = [ABOVE_INR];
    const body = await (await getGuest("salaryMin=840000&belowFloor=1&category=engineering&page=1&pageSize=10&sortBy=newest")).json();
    // Under the defect the marking read 840000 as USD, converted it to about 84,000,000 rupees, and marked this row.
    // This is the cell that catches both sides agreeing on the WRONG number, which the first cell cannot.
    expect(marked(body)).toEqual([]);
  });

  it("a request that names its currency is unchanged", async () => {
    state.tables.jobs = [BELOW_INR, ABOVE_INR];
    state.tables.jobs_public = [BELOW_INR, ABOVE_INR];
    const body = await (await getGuest("salaryMin=840000&salaryMinCurrency=USD&belowFloor=1&category=engineering&page=1&pageSize=10&sortBy=newest")).json();
    // A USD floor of 840,000 is far above both rupee rows, so both are below it - the requested currency still wins.
    expect(marked(body).sort()).toEqual([BELOW_INR.id, ABOVE_INR.id].sort());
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
    const res = await getGuest("belowFloor=1&category=engineering&page=1&pageSize=10&sortBy=newest");
    const body = await res.json();
    // Provenance asserted, not inferred from an absence: `?.relaxations?.includes("salary") !== true` was true when the
    // field was missing entirely, so a page that stopped carrying provenance at all passed this cell (28 Dec). The
    // strict row's own shape is the assertion, the same one the sibling cell above uses.
    for (const j of body.jobs) expect(j.tierProvenance, `row ${j.id}`).toEqual({ tier: 0, relaxations: [] });
    // And nothing was lifted, said the way the page says it: no rung in the body, none in the header.
    expect(body.relaxed).toBeUndefined();
    expect(res.headers.get("x-cm-relaxed")).toBeNull();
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

describe("a display slug filters the same rows as the canonical value (owner report, 16 Dec)", () => {
  const MKT = mk("00000000-0000-4000-8000-000000000021", { category: "marketing", title: "Growth Marketer" });
  const MKT2 = mk("00000000-0000-4000-8000-000000000022", { category: "marketing", title: "SEO Lead" });
  const ENG = mk("00000000-0000-4000-8000-000000000023", { category: "engineering", title: "Backend Engineer" });
  const strictIds = (body: any) => (body.jobs || [])
    .filter((j: any) => (j.tierProvenance?.tier ?? 0) === 0)
    .map((j: any) => j.id);

  beforeEach(() => {
    process.env.JOB_FUNCTION_FILTER_V2_ENABLED = "true";
    state.tables.jobs = [MKT, MKT2, ENG];
    state.tables.jobs_public = state.tables.jobs;
  });
  afterEach(() => { delete process.env.JOB_FUNCTION_FILTER_V2_ENABLED; });

  it("marketing-and-growth returns the same STRICT rows as marketing, and that set is not empty", async () => {
    // Live on 0fb57db2, same filters: category=marketing gave 50 strict rows, category=marketing-and-growth gave 0 -
    // because the job-function expression was built from the raw value, "marketing-and-growth" is one unknown token to
    // the tokenizer, and a non-null expression REPLACES the category filter. The reader picked a category and was shown
    // every category. Equality alone would pass with two empty sets, which is exactly the broken state, so the count is
    // asserted first.
    const canonical = await (await get("category=marketing&sortBy=newest&pageSize=50&page=1")).json();
    const display = await (await get("category=marketing-and-growth&sortBy=newest&pageSize=50&page=1")).json();
    expect(strictIds(canonical).length).toBeGreaterThan(0);
    expect(strictIds(display).length).toBeGreaterThan(0);
    expect(strictIds(display)).toEqual(strictIds(canonical));
    // And the filter is still applied: a row outside the category is never a strict match for either spelling.
    expect(strictIds(display)).not.toContain(ENG.id);
    expect(strictIds(canonical)).not.toContain(ENG.id);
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

  it("a page short because the rungs ran out still promises the next", async () => {
    // The walk fills what it can. When it runs out of rungs the page can still come back shorter than pageSize, and
    // that is not the end of the list: the client reads the flag and the cursor rather than the page's length
    // (page.tsx:2278 proves the end from `!nextCursor && !hasNextPage`; service.ts:949 only falls back to
    // `rows.length >= pageSize` when the field is absent). A short page read as "no more jobs" is the 106-card stop.
    const body = await (await get("category=engineering&jobType=full-time&country_code=IN&page=1&pageSize=10&sortBy=newest")).json();
    expect(ids(body)).toEqual([STRICT.id, PART_TIME.id, SALES.id, WORLDWIDE.id]);
    expect(body.jobs.length).toBeLessThan(10);
    expect(body.hasNextPage).toBe(true);
    // The cursor continues in the last row's rung, so the walk is not restarted from the top.
    expect(decodeCursor(body.nextCursor)?.rung).toBe(3);
  });

  it("a rung page never re-serves a row the strict page already showed", async () => {
    // The strict read on a rung request is anchored at the rung's row, which sorts BELOW the strict rows the first page
    // served - so without the guard it hands them back on every rung page. Measured before the fix: page two came back
    // [strict-1, category-1] with strict-1 already on page one. One rung per batch is only worth having if the batches
    // partition the list.
    // Scoped to the rung batches on purpose: the tail batch below them is a different story (searchTail.test.ts says
    // which, and why), and pretending otherwise here would hide it.
    const pages = await walk("category=engineering&jobType=full-time&country_code=IN&page=1&pageSize=10&sortBy=newest");
    const seen = new Set<string>();
    for (const page of pages) {
      const rungRows = (page.jobs as any[]).filter((j: any) => (j.tierProvenance?.relaxations ?? []).length > 0);
      if (rungRows.length === 0) continue;
      const isTailBatch = (rungRows[0].tierProvenance?.relaxations ?? []).length > 1;
      if (isTailBatch) break;
      for (const j of rungRows) {
        expect(seen.has(String(j.id)), `${j.id} was served twice by the rungs`).toBe(false);
        seen.add(String(j.id));
      }
    }
    expect(seen.size).toBe(3);
  });

  it("a page the walk served from is never topped up from the tail", async () => {
    // The tail fills a page only when no rung served a row on it. A page the walk served from keeps its rows and its
    // cursor: a tail row would both mix a wider batch onto the page and overwrite the cursor with the tail's tier,
    // which skips every rung still ahead.
    const body = await (await get("category=engineering&jobType=full-time&country_code=IN&page=1&pageSize=10&sortBy=newest")).json();
    expect(body.jobs.every((j: any) => (j.tierProvenance?.tier ?? 0) <= MAX_RUNGS_PER_PAGE)).toBe(true);
    expect(body.relaxed.rungs).toEqual(["job_type", "category", "other_countries"]);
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

describe("the walk is bounded (main, 20 Dec 2026)", () => {
  it("stops at MAX_RUNGS_PER_PAGE, and the short page carries the relaxed labelling", async () => {
    // Four rungs are planned here (job type, place, category, country) and each answers one row. The walk may take
    // three, so the page comes back short - and short with its labelling, never as a plain list: the response names
    // the three rungs that put rows on it, and the country row the fourth rung would have served is not on it.
    const OLD = mk("00000000-0000-4000-8000-000000000007", {
      posted_at: new Date(NOW - 4 * 86_400_000).toISOString(), title: "Backend Engineer (four days old)",
    });
    const PUNE = mk("00000000-0000-4000-8000-000000000006", { location: "Pune, India", title: "Backend Engineer II" });
    state.tables.jobs = [STRICT, OLD, PART_TIME, PUNE, SALES, WORLDWIDE];
    state.tables.jobs_public = state.tables.jobs;
    const body = await (await get("category=engineering&jobType=full-time&location=Bengaluru&country_code=IN&datePosted=1d&page=1&pageSize=10&sortBy=newest")).json();
    // Three rungs walked, one row each, in ladder order; the country rung is still ahead and its row is not served.
    expect(ids(body)).toEqual([STRICT.id, OLD.id, PART_TIME.id, PUNE.id, SALES.id]);
    expect(ids(body)).not.toContain(WORLDWIDE.id);
    expect(body.jobs.length).toBeLessThan(10);
    expect(body.relaxed.rungs).toEqual(["job_type", "place", "category"]);
    expect(distinctRungsOnPage(body)).toBe(MAX_RUNGS_PER_PAGE);
    expect(body.hasNextPage).toBe(true);
  });
});

// 21 Dec 2026, found live on baae13b154b5 (guest, country_code=IN, sortBy=newest, page number only): page 2500 came
// back as page 1 - same first row, same nextCursor character for character. Two rules carry that: a page-number request
// whose position the budget cut never located must not run the ladder (it would read the relaxed set from its own top),
// and the tail must take the page's own offset rather than reading the corpus from 0. The cursor itself is not changed
// here: a keyset cursor names the page's oldest posted_at row, which is the correct position for a walk on a page
// displayed verified-first.
describe("a page-number walk is positioned, and its cursor describes its own body", () => {
  const R = (i: number) =>
    mk(`00000000-0000-4000-8000-00000000010${i}`, {
      posted_at: new Date(NOW - i * 60_000).toISOString(),
      created_at: new Date(NOW - i * 60_000).toISOString(),
    });
  const rows6 = () => [R(1), R(2), R(3), R(4), R(5), R(6)];

  it("a page past the corpus is empty and ends the walk, never page 1 again", async () => {
    // page=4, not page=1000 (22 Dec): past MAX_OFFSET_PAGE the route now refuses with a 400 before reading, so a deep
    // page number can no longer express "past the corpus". The intent of this cell - an empty page that ENDS the walk
    // rather than silently restarting at page 1 - is unchanged, and page 4 is past this six-row corpus at pageSize 2.
    const body: any = await (await get("category=engineering&sortBy=newest&page=4&pageSize=2")).json();
    expect(ids(body)).toEqual([]);
    expect(body.hasNextPage).toBe(false);
    expect(body.nextCursor).toBeNull();
  });

  it("a located deep page still serves its own rows", async () => {
    state.tables.jobs = rows6();
    state.tables.jobs_public = rows6();
    const all = ids({ jobs: rows6() });
    const body: any = await (await get("category=engineering&sortBy=newest&page=2&pageSize=2")).json();
    expect(ids(body)).toEqual([all[2], all[3]]);
  });
});

// Reviewer, 25 Dec, on 19bf4e2b: the work-model rung cleared `workModel` and not `remoteOnly`, so for a reader with the
// Remote chip ticked the rung's query came out identical to the strict one and the rung did nothing at all on this path.
// /api/jobs/recommended clears both, which is why no cell there could see it. These two cells are the difference between
// "the rung is planned" and "the rung admits a row": the second is the one that was missing, and it fails on the bug.
describe("the work-model rung widens, rather than repeating the strict query", () => {
  const REMOTE_ROW = mk("00000000-0000-4000-8000-0000000000b1", {
    title: "Backend Engineer, Remote", location: "Remote", remote: true, remote_scope: "remote", remote_eligibility: "worldwide",
  });
  const ONSITE_ROW = mk("00000000-0000-4000-8000-0000000000b2", {
    title: "Backend Engineer, On-site", location: "Bengaluru, India", remote: false, remote_scope: "onsite",
  });

  it("a reader with Remote ticked and a work model set gets the row the strict query refused", async () => {
    state.tables.jobs = [REMOTE_ROW, ONSITE_ROW];
    state.tables.jobs_public = [REMOTE_ROW, ONSITE_ROW];

    const res = await get("remoteOnly=true&workModel=remote&pageSize=25");
    const body: any = await res.json();

    // The strict query applies remote.eq.true and the work-model or-list as two separate clauses, so it admits the
    // remote row and refuses the on-site one. A rung that clears only the or-list leaves remote.eq.true in place and
    // finds nothing new; one that clears both admits the on-site row and says so.
    expect(ids(body)).toContain(REMOTE_ROW.id);
    expect(ids(body)).toContain(ONSITE_ROW.id);
    expect(res.headers.get("x-cm-relaxed")).toContain("work_model");
    expect(
      body.jobs.find((j: any) => j.id === ONSITE_ROW.id)?.tierProvenance?.relaxations ?? [],
      "the widened row says which filter gave way, on the row itself",
    ).toContain("work_model");
  });
});

describe("a job-function pick gets a rung of its own", () => {
  // 25 Dec 2026. The pick is a column predicate, so before this the ladder could not give it away: planRungs was called
  // without a job_function key, the strict query was the only query, and a pick with nothing behind it answered an
  // empty page. The feed has done this since #3557; this route now follows the same shape - the rung is planned on the
  // pick RESOLVING, and the rung's own read drops the predicate rather than folding the pick into the category rung.
  beforeEach(() => { process.env.JOB_FUNCTION_PILL_FILTER_ENABLED = "true"; });
  afterEach(() => { delete process.env.JOB_FUNCTION_PILL_FILTER_ENABLED; });

  const sales = mk("00000000-0000-4000-8000-000000000501", {
    title: "Account Executive", job_function_category: "Sales", job_function_section: "Inside Sales",
  });
  const nursing = mk("00000000-0000-4000-8000-000000000502", {
    title: "Registered Nurse", job_function_category: "Healthcare", job_function_section: "Nursing",
  });

  it("plans job_function and gives the pick away instead of answering an empty page", async () => {
    state.tables = { ...state.tables, jobs: [sales, nursing], jobs_public: [sales, nursing] };
    const body: any = await (await get("jobFunctionCategory=Product&pageSize=10&sortBy=newest&eligibility=off")).json();
    expect(ids(body).sort()).toEqual([sales.id, nursing.id].sort());
    expect(body.relaxed?.rungs ?? []).toEqual(["job_function"]);
    expect(body.relaxed?.labels ?? []).toEqual(["Job function"]);
    for (const job of body.jobs) {
      expect(job.tierProvenance?.relaxations ?? []).toEqual(["job_function"]);
    }
  }, 20000);

  it("plans nothing for a name the taxonomy does not know", async () => {
    state.tables = { ...state.tables, jobs: [sales, nursing], jobs_public: [sales, nursing] };
    const body: any = await (await get("jobFunctionCategory=Astrology&pageSize=10&sortBy=newest&eligibility=off")).json();
    expect(ids(body)).toEqual([]);
    expect(body.relaxed?.rungs ?? []).toEqual([]);
  }, 20000);
});
