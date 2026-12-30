import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

// SEARCH_ID_FIRST_PAGE_ENABLED: the plain list path runs the filtered/ordered query selecting only `id` first
// (index-only), then fetches the page rows by id with the full column list and re-sorts into the id order.
// Rows, order and count must be identical to the flag-off single query. (harness copied from skipVerifiedFirstRoute.test.ts)

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  selects: [] as Array<{ table: string; cols: string }>,
  inFilters: [] as Array<{ table: string; col: string; vals: unknown[] }>,
  // Every ORDER BY the route asked for, in order. The id-first hydrate must ask for none (22 Dec).
  orders: [] as Array<{ table: string; col: string }>,
  // Every LIMIT the route asked for. The id-only pass on the multi-word shape asks for 200 ids, not pageSize+1.
  limits: [] as Array<{ table: string; n: number }>,
  shuffleOnIn: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    let usedIn = false;
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then")
          return (res: any, rej: any) => {
            let data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
            if (usedIn && state.shuffleOnIn) data = [...data].reverse();
            return Promise.resolve({ data, count: data.length, error: null }).then(res, rej);
          };
        if (prop === "select") return (cols: string) => (state.selects.push({ table, cols: String(cols) }), b);
        if (prop === "in") return (c: string, vals: unknown[]) => ((usedIn = true), state.inFilters.push({ table, col: c, vals }), b);
        if (prop === "order") return (c: string) => (state.orders.push({ table, col: c }), b);
        if (prop === "limit") return (n: number) => (state.limits.push({ table, n }), b);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        const user = state.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const mk = (n: number) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, title: `Role ${n}`, company: "Acme", location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "IN", job_type: "full-time", verified: false,
  posted_at: new Date(Date.UTC(2026, 11, 8, 12, 0) - n * 3600e3).toISOString(), created_at: new Date().toISOString(),
  top_keywords: [], company_id: "co_1", status: "active", is_active: true,
});

let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

// Owner, 13 Dec 15:04 ("login jaroori he"): search requires a session. These cases assert the query shape,
// not the reader, so the caller is a plain signed-in Free account.
const AUTH = { Authorization: "Bearer tok-free" };
const get = (qs: string) => search(new Request(`http://localhost/api/jobs/search?${qs}`, { headers: AUTH }));
const ids = async (res: Response) => ((await res.json()).jobs as any[]).map((j) => j.id);
const QS = "country=IN&jobType=full-time&workModel=remote";
// The same filters minus the country (SPEC 23, 29 Dec 2026). The two-read pass needs an active filter AND no in-memory
// authority: a country in the request now activates the eligibility authority for every reader, saved locations or not,
// and that authority decides on the row's own columns (country, location text, remote_scope), so an id-only pass cannot
// apply it. The country shape therefore takes the scan every other in-memory filter takes, and it is pinned in its own
// cell below rather than asserted as the two-read shape.
const QS_NO_COUNTRY = "jobType=full-time&workModel=remote";

describe("SEARCH_ID_FIRST_PAGE_ENABLED", () => {
  beforeEach(() => {
    delete process.env.SEARCH_ID_FIRST_PAGE_ENABLED;
    // Query-count assertions: the ladder would add its own queries to a short page, so it is off here.
    process.env.TIER_CONTINUATION_ENABLED = "false";
    state.selects = [];
    state.inFilters = [];
    state.orders = [];
    state.limits = [];
    state.shuffleOnIn = false;
    state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
    state.tables = { jobs: [mk(1), mk(2), mk(3)], jobs_public: [mk(1), mk(2), mk(3)], subscriptions: [] };
  });

  it("flag OFF: one jobs query with the full column list, no id-only pass, no id IN filter", async () => {
    const res = await get(QS);
    expect(res.status).toBe(200);
    const jobsSelects = state.selects.filter((s) => s.table.startsWith("jobs"));
    expect(jobsSelects.length).toBe(1);
    expect(jobsSelects[0].cols).not.toBe("id");
    expect(jobsSelects[0].cols).toContain("title");
    expect(state.inFilters.filter((f) => f.table.startsWith("jobs")).length).toBe(0);
    expect(await ids(res)).toEqual(state.tables.jobs.map((r) => r.id));
  });

  it("flag ON: id-only pass first, then a full-column fetch by id; rows and order identical", async () => {
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    const res = await get(QS_NO_COUNTRY);
    expect(res.status).toBe(200);
    const jobsSelects = state.selects.filter((s) => s.table.startsWith("jobs"));
    expect(jobsSelects.length).toBe(2);
    expect(jobsSelects[0].cols).toBe("id");
    expect(jobsSelects[1].cols).toContain("title");
    const inF = state.inFilters.filter((f) => f.table.startsWith("jobs"));
    expect(inF.length).toBe(1);
    expect(inF[0].col).toBe("id");
    expect(inF[0].vals).toEqual(state.tables.jobs.map((r) => r.id));
    expect(await ids(res)).toEqual(state.tables.jobs.map((r) => r.id));
  });

  it("flag ON and a country in the request: ONE full-column read, because eligibility decides on the row", async () => {
    // SPEC 23 (29 Dec 2026): a country in the request is the eligibility scope whether or not the reader has saved
    // locations, so this request now runs the eligibility authority - and that authority decides on the row's own
    // columns (`isJobEligible` reads country_code, country, location text, remote, remote_scope, remote_eligibility).
    // An id-only pass cannot apply it: the pass would return ids, the hydrate would fetch the rows, and the page would
    // then be short by however many the authority rejected - which is the short-page defect the scan exists to avoid.
    // So the read is the scan every in-memory filter on this route already takes (`scanSize = max(pageSize, 100)`, five
    // windows at most), not a new shape invented for this card.
    //
    // The cost, as work rather than as a stopwatch: this request used to be two round trips fetching 26 ids and then 26
    // full rows; it is now one round trip fetching up to 101 full rows per window. Fewer round trips, more rows, and the
    // wall-clock comparison needs the deployed build - the number is the keeper's to take, on the same protocol as the
    // measurement that justified the two-read pass in the first place.
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    const res = await get(QS);
    expect(res.status).toBe(200);
    const jobsSelects = state.selects.filter((s) => s.table.startsWith("jobs"));
    expect(jobsSelects.length, "the eligibility scan reads once per window").toBe(1);
    expect(jobsSelects[0].cols).toContain("country_code");
    expect(jobsSelects[0].cols).not.toBe("id");
    // Same rows and same order as the two-read shape would have returned for the same request.
    expect(await ids(res)).toEqual(state.tables.jobs.map((r) => r.id));
  });

  it("flag ON with no filter at all: ONE read, because there is no sparse shape to avoid", async () => {
    // Measured live on 07d4647e (build d6d02329b5be), guest, plain page 1: `db 1048ms (reads 2)`. The pass exists for
    // "sparse filter shapes heap-fetch every candidate when 26 columns are selected" - a claim about a FILTERED read.
    // On a bare page 1 the ordered scan already returns its first 26 rows, so the id-only pass repeats that scan (its
    // visibility predicate touches heap columns, so it is not index-only) and the hydrate reads the rows a second time.
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    state.tables = { jobs: Array.from({ length: 30 }, (_, i) => mk(i + 1)), jobs_public: Array.from({ length: 30 }, (_, i) => mk(i + 1)), subscriptions: [] };
    const res = await get("page=1&pageSize=25");
    expect(res.status).toBe(200);
    const jobsSelects = state.selects.filter((s) => s.table.startsWith("jobs"));
    expect(jobsSelects.length, `selects: ${JSON.stringify(jobsSelects)}`).toBe(1);
    expect(jobsSelects[0].cols).not.toBe("id");
    expect(state.inFilters.filter((f) => f.table.startsWith("jobs")).length).toBe(0);
    // And the read it did take is still REPORTED (22 Dec, found live on 28b40356): with the gate on, this branch was
    // the only one on the route whose statement bypassed the db timer, so the response said `db;dur=0` with no read
    // count at all - a page that had just read 25 rows claiming the database cost nothing.
    const dbMark = (res.headers.get("Server-Timing") ?? "").split(", ").find((m) => m.startsWith("db;dur=")) ?? "";
    // The shape is named too: a bare `reads 1` still leaves "one read of what" unanswered, and the shape was already
    // computed here - it was only being written to a log line.
    expect(dbMark, `server-timing: ${res.headers.get("Server-Timing")}`).toContain('desc="reads 1 page-1-keyset"');
    // And the page is the page: the same 25 rows in the same order as the flag-off path serves.
    const onIds = await ids(res);
    expect(onIds).toHaveLength(25);
    delete process.env.SEARCH_ID_FIRST_PAGE_ENABLED;
    const offIds = await ids(await get("page=1&pageSize=25"));
    expect(onIds).toEqual(offIds);
  });

  it("flag ON with a multi-word q and a filter: the two-pass runs, and pass 1 asks for 200 ids", async () => {
    // The multi-word shape is the one the pass was built for. Its query is `order posted_at desc limit 200`, so pass 1
    // reads 200 ids and pass 2 hydrates only the rows the page returns - which is why companies and job_descriptions
    // stop running once per candidate row. The `!isMultiWord` guard in the gate excluded exactly this shape.
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    state.tables = {
      jobs: Array.from({ length: 30 }, (_, i) => mk(i + 1)),
      jobs_public: Array.from({ length: 30 }, (_, i) => mk(i + 1)),
      subscriptions: [],
    };
    const res = await get("q=software%20engineer&page=1&pageSize=25");
    expect(res.status).toBe(200);
    const jobsSelects = state.selects.filter((s) => s.table.startsWith("jobs"));
    expect(jobsSelects.length, `selects: ${JSON.stringify(jobsSelects)}`).toBe(2);
    expect(jobsSelects[0].cols).toBe("id");
    expect(jobsSelects[1].cols).toContain("title");
    const idPassLimits = state.limits.filter((l) => l.table.startsWith("jobs"));
    expect(idPassLimits.length, `limits: ${JSON.stringify(state.limits)}`).toBeGreaterThan(0);
    expect(idPassLimits[0].n).toBe(200);
    const onIds = await ids(res);
    expect(onIds.length).toBeGreaterThan(0);
    delete process.env.SEARCH_ID_FIRST_PAGE_ENABLED;
    expect(onIds).toEqual(await ids(await get("q=software%20engineer&page=1&pageSize=25")));
  });

  it("the hydrate is a lookup by id: it asks for no ORDER BY", async () => {
    // `where id in (...26 ids...) order by posted_at desc` is not a primary-key lookup: the planner has to choose
    // between walking the list index past every row it is not looking for and sorting the matches. The order was never
    // read either - orderSurvivors restores it from the ids the pass returned.
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    const res = await get(QS_NO_COUNTRY);
    expect(res.status).toBe(200);
    const jobsSelects = state.selects.filter((s) => s.table.startsWith("jobs"));
    expect(jobsSelects.length, "the filtered shape still takes the id-only pass").toBe(2);
    expect(jobsSelects[0].cols).toBe("id");
    // One sort chain, all of it the id pass's own (verified, posted_at, id). A second chain of three would be the
    // hydrate ordering a lookup whose order nothing reads.
    const jobsOrders = state.orders.filter((o) => o.table.startsWith("jobs"));
    expect(jobsOrders.map((o) => o.col), `orders: ${JSON.stringify(jobsOrders)}`).toEqual(["verified", "posted_at", "id"]);
  });

  it("flag OFF and flag ON return the same body: rows, order, count, cursor, hasNextPage", async () => {
    // The claim is that the two-pass fetch is invisible to the client, so compare the whole response, not just ids.
    // scoreRevision is the only field that can differ: it hashes the recency points at the response's own reference
    // instant, so two requests a second apart legitimately differ there. Everything else must be deep equal.
    const strip = (body: any) => ({
      ...body,
      // Destructured out on purpose, not read: the `_` name is what the lint config's unused-vars allowlist expects.
      jobs: (body.jobs as any[]).map(({ scoreRevision: _scoreRevision, ...rest }) => rest),
    });
    const compare = async () => {
      delete process.env.SEARCH_ID_FIRST_PAGE_ENABLED;
      const off = strip(await (await get(QS)).json());
      process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
      const on = strip(await (await get(QS)).json());
      expect(on.jobs.map((j: any) => j.id)).toEqual(off.jobs.map((j: any) => j.id));
      expect(on.totalCount).toBe(off.totalCount);
      expect(on.hasNextPage).toBe(off.hasNextPage);
      expect(on.nextCursor).toBe(off.nextCursor);
      expect(on.totalCountScope).toBe(off.totalCountScope);
      expect(on).toEqual(off);
      return off;
    };

    await compare();

    // A page that is not the whole result set: the cursor and hasNextPage have to agree too, and pass 2 comes back
    // in primary-key order, so the re-sort is what keeps the order identical.
    state.tables = { jobs: Array.from({ length: 30 }, (_, i) => mk(i + 1)), jobs_public: Array.from({ length: 30 }, (_, i) => mk(i + 1)), subscriptions: [] };
    state.shuffleOnIn = true;
    const off = await compare();
    expect(off.jobs.length).toBeGreaterThan(0);
    expect(off.hasNextPage).toBe(true);
    expect(typeof off.nextCursor).toBe("string");
  });

  it("flag ON: a shuffled pass-2 result is re-sorted into the pass-1 id order (orderSurvivors)", async () => {
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    state.shuffleOnIn = true;
    const res = await get(QS);
    expect(res.status).toBe(200);
    // Pass 2 returned the rows reversed; the response must still follow the pass-1 id order.
    expect(await ids(res)).toEqual(state.tables.jobs.map((r) => r.id));
  });
});

// `precache` is everything from handler entry to the rows-cache read, and `db` counts only the feed queries, so a
// request could make three or four database round trips and report `db;dur=0`. These cells hold the four hop marks
// that split it (28 Dec 2026): the session check, the entitlement/preferences/resume trio, the display answers and the
// exclusions. Each is its own span, and a hop that cannot run reports 0 with a state rather than going missing.
describe("precache split", () => {
  // This block is outside the describe above, so it sets its own reader: the fixture is the same signed-in Free
  // account the other cells use, and a fixture that cannot reach the signed-in branch would make these marks
  // untestable for the reason that matters.
  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "false";
    state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
    state.tables = { jobs: [mk(1), mk(2), mk(3)], jobs_public: [mk(1), mk(2), mk(3)], subscriptions: [] };
  });

  const find = (res: Response, name: string) =>
    (res.headers.get("Server-Timing") ?? "").split(", ").find((m) => m.startsWith(`${name};dur=`)) ?? "";

  it("signed in: the session check and the reader's trio are named, not buried in the catch-all", async () => {
    const res = await get(QS);
    expect(res.status).toBe(200);
    const st = res.headers.get("Server-Timing") ?? "";
    expect(find(res, "preauth"), st).toContain('desc="token"');
    expect(find(res, "preent"), st).toContain('desc="3-reads"');
    expect(find(res, "predisp"), st).toMatch(/^predisp;dur=\d+$/);
    expect(find(res, "preexcl"), st).toMatch(/^preexcl;dur=\d+$/);
    expect(find(res, "precache"), st).toMatch(/^precache;dur=\d+$/);
  });

  it("guest: the hops that cannot run report 0 with a state, so the split has no holes", async () => {
    const res = await search(new Request(`http://localhost/api/jobs/search?${QS}`));
    const st = res.headers.get("Server-Timing") ?? "";
    expect(st, `status ${res.status}`).not.toBe("");
    expect(find(res, "preauth"), st).toBe('preauth;dur=0;desc="none"');
    expect(find(res, "preent"), st).toBe('preent;dur=0;desc="none"');
    expect(find(res, "predisp"), st).toMatch(/^predisp;dur=\d+$/);
    expect(find(res, "preexcl"), st).toMatch(/^preexcl;dur=\d+$/);
  });
});

// 28 Dec 2026: `db` is one number over the page reads, so it cannot say which of them carries the seconds. Each named
// stage now reports its own duration and row count beside it. The cell asserts the marks exist and carry a row count -
// what they measure is the point; what they say is for the live read.
describe("the db stages name themselves", () => {
  beforeEach(() => {
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    process.env.TIER_CONTINUATION_ENABLED = "false";
    state.selects = [];
    state.inFilters = [];
    state.orders = [];
    state.limits = [];
    state.shuffleOnIn = false;
    state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
    state.tables = { jobs: [mk(1), mk(2), mk(3)], jobs_public: [mk(1), mk(2), mk(3)], subscriptions: [] };
  });

  // The two-pass runs on a filter with no in-memory authority (the cell above says so: a country in the request makes
  // eligibility decide on the row, and then there is no id-only pass to name), so the marks for its two reads are
  // asserted on the query that actually issues them.
  it("reports the id read and the hydrate as their own marks, with row counts", async () => {
    const res = await search(new Request(`http://localhost/api/jobs/search?${QS_NO_COUNTRY}`, {
      headers: { ...AUTH, "x-cm-timing": "full" },
    }));
    expect(res.status).toBe(200);
    const timing = res.headers.get("Server-Timing") || "";
    const idMark = /dbid;dur=\d+;desc="rows \d+"/.exec(timing);
    const hydrateMark = /dbhydrate;dur=\d+;desc="rows \d+"/.exec(timing);
    expect(idMark, `dbid mark missing from: ${timing}`).toBeTruthy();
    expect(hydrateMark, `dbhydrate mark missing from: ${timing}`).toBeTruthy();
    // And they are stages of `db`, not a replacement for it: the total is still reported.
    expect(timing).toMatch(/db;dur=\d+/);
  });

  // The other page-1 shape, and the common one: a country filter runs the eligibility window scan instead of the
  // two-pass, so it names its own read - one aggregated mark for the whole scan, with what the page kept and how many
  // windows it took. Without this the busiest page-1 read on the route was the one page-1 read with no named stage.
  it("names the eligibility window scan as one stage, with the rows it kept and the windows it took", async () => {
    const res = await search(new Request(`http://localhost/api/jobs/search?${QS}`, {
      headers: { ...AUTH, "x-cm-timing": "full" },
    }));
    expect(res.status).toBe(200);
    const timing = res.headers.get("Server-Timing") || "";
    const windowMark = /dbwindow;dur=\d+;desc="rows \d+ batches \d+"/.exec(timing);
    expect(windowMark, `dbwindow mark missing from: ${timing}`).toBeTruthy();
    // It is a stage of `db`, not a replacement for it, and the two-pass marks belong to the other path.
    expect(timing).toMatch(/db;dur=\d+/);
    expect(timing).not.toMatch(/dbid;dur=/);
  });
})