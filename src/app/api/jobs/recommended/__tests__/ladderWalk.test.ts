// The ladder walk harness for /api/jobs/recommended.
//
// Every ladder decision in this route is a decision about a WALK, not about one answer: a page hands a rung to the
// cursor, the next request walks it from an anchor, and the page in between is what the reader actually sees. So this
// file drives the route request by request and records the page each rung renders - which rows, which rung the page
// says gave way, what each row claims about itself, and whether the page promises another one.
//
// It exists for the empty-page gate: a page one that serves nothing must step the ladder instead of answering a bare
// empty list. A gate is only right if the page it produces shows ONE rung, names that rung, and promises the next one
// honestly, so the harness asserts exactly that on every page of every walk rather than on the one page a cell names.
//
// Mocked Supabase only (same evaluation approach as route.test.ts and tierContinuation.test.ts); never a real database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr, evalPostgrestNode } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { FEED_TAIL_HELD_MAX, FEED_TAIL_SERVED_MAX, parseFeedTailCursor } from "@/lib/pagination/feedTailCursor";
import { parseRankedFeedCursor } from "@/lib/pagination/rankedFeedCursor";
import { feedCursorSecret, servedKey, signFeedTailCursor, signRankedFeedCursor } from "@/lib/pagination/feedTailCursorSigning";
import { isCompanyMarkRead as isCompanyMark } from "./jobsReadLabel";

afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, jobQueries: 0, poolQueries: 0, failRead: null as null | ((size: number) => false | "error" | "no row list"), reads: [] as Array<{ size: number; calls: string[] }> }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let isCompanyMarkRead = false;
    const run = () => {
      if (table.startsWith("jobs")) {
        state.jobQueries += 1;
        if (!isCompanyMarkRead) state.poolQueries += 1;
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
      const size = range ? range[1] - range[0] + 1 : 0;
      if (table.startsWith("jobs") && !isCompanyMarkRead && range) state.reads.push({ size, calls });
      const failure = table.startsWith("jobs") && !isCompanyMarkRead && range && state.failRead?.(size);
      if (failure) return { data: null, error: failure === "error" ? { message: "read failed" } : null };
      if (range) data = data.slice(range[0], range[1] + 1);
      return { data, error: null };
    };
    const calls: string[] = [];
    const b: any = new Proxy({}, {
      get(_t, prop) {
        const step = stepOf(prop);
        return typeof step === "function" && ["eq", "in", "or", "not", "gte", "gt", "lt", "lte", "is", "ilike"].includes(String(prop))
          ? (...args: any[]) => { calls.push(`${String(prop)}(${JSON.stringify(args)})`); return (step as any)(...args); }
          : step;
      },
    });
    const stepOf = (prop: string | symbol): any => {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => ((isCompanyMarkRead = isCompanyMarkRead || isCompanyMark(cols)), b);
        if (prop === "eq") return (c: string, v: unknown) => ((isCompanyMarkRead = isCompanyMarkRead || c === "id"), preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        // A relaxed rung's read carries the complement of its strict dimension. Without these the fake would silently
        // ignore the exclusion and a rung that re-serves a strict row would still look green.
        if (prop === "not") return (c: string, op: string, v: unknown) => (preds.push((r) => evalPostgrestNode(`${c}.${op}.${v}`, r) === false), b);
        if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "gt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] > v), b);
        if (prop === "lt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] < v), b);
        if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "is") return (c: string, v: any) => (preds.push((r) => (v === "null" ? r[c] == null : String(r[c]) === String(v))), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
    };
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => {
      if (t === "tok-free") return { data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null };
      return { data: { user: null }, error: { message: "invalid" } };
    } },
    from,
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const DAY = 864e5;
const base = Date.now() - 5 * DAY;
const UID = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const job = (id: string, o: Record<string, unknown>) => ({
  id, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  salary_min: 100000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$100k - $120k",
  source_type: "direct", source: "direct", status: "active", is_active: true,
  posted_at: new Date(base).toISOString(), created_at: new Date(base).toISOString(), ...o,
});

// Full-time engineering rows in India. The reader below asks for contract roles, so the strict pool is empty and the
// job-type rung is the first thing that can answer - the shape the empty-page gate is about.
const FT1 = job(UID(1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(base + 2 * DAY).toISOString() });
const FT2 = job(UID(2), { title: "Backend Developer", location: "Pune, India", country_code: "IN", country: "IN", posted_at: new Date(base + DAY).toISOString() });

let GET: (r: Request) => Promise<Response>;

type Page = {
  n: number;
  ids: string[];
  /** The rungs the page says gave way, from `relaxed.rungs`. Empty on a strict page. */
  rungs: string[];
  /** The reader-facing names for those rungs, from `relaxed.labels`. */
  labels: string[];
  /** Each row's own claim about itself, from `tierProvenance.relaxations`. */
  rowRungs: string[][];
  hasNextPage: boolean;
  nextCursor: string | null;
  /** The rung the cursor hands on, read out of the cursor the page returned. */
  cursorRung: string | null;
  degraded: string | null;
};

const onePage = async (qs: string, cursor: string | null, pageSize: number, page = 1, guest = false): Promise<Page & { body: any }> => {
  const url = `http://localhost/api/jobs/recommended?pageSize=${pageSize}&page=${page}${qs}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
  const res = await GET(new Request(url, { headers: guest ? {} : { Authorization: "Bearer tok-free" } }));
  const body = await res.json();
  return {
    n: 0,
    ids: (body.jobs || []).map((j: any) => j.id),
    rungs: body.relaxed?.rungs ?? [],
    labels: body.relaxed?.labels ?? [],
    rowRungs: (body.jobs || []).map((j: any) => j.tierProvenance?.relaxations ?? []),
    hasNextPage: Boolean(body.hasNextPage),
    nextCursor: body.nextCursor ?? null,
    cursorRung: body.nextCursor ? (parseFeedTailCursor(body.nextCursor)?.rung ?? null) : null,
    degraded: body.degraded ?? null,
    body,
  };
};

/**
 * Drive the route from page one until the cursor stops or the cap is reached, and record every page it renders.
 * This is the harness: a cell that needs to know what a rung looks like to a reader asks this, not the payload of one
 * hand-picked request.
 */
const walk = async (qs = "", opts: { pageSize?: number; max?: number; guest?: boolean; between?: (served: number) => void } = {}): Promise<Page[]> => {
  const pageSize = opts.pageSize ?? 50;
  const pages: Page[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < (opts.max ?? 8); i++) {
    const p = await onePage(qs, cursor, pageSize, 1, opts.guest);
    pages.push({ ...p, n: i + 1 });
    if (!p.nextCursor) break;
    cursor = p.nextCursor;
    opts.between?.(pages.length);
  }
  return pages;
};

/** A page's own words, for a failure message: what the reader would have seen. */
const render = (pages: Page[]) => pages.map((p) =>
  `page ${p.n}: ${p.ids.length} row(s)${p.ids.length ? ` [${p.ids.join(", ")}]` : ""}` +
  `${p.rungs.length ? ` rung=${p.rungs.join("+")} label=${p.labels.join("+")}` : " strict"}` +
  `${p.cursorRung ? ` -> hands on ${p.cursorRung}` : ""} hasNextPage=${p.hasNextPage}` +
  `${p.degraded ? ` degraded=${p.degraded}` : ""}`
).join("\n");

/**
 * The invariants every ladder page must keep, checked on every page of every walk rather than on the page a cell
 * happens to name. Each one is a way a page can be wrong while its row count still looks right.
 */
const expectHonestPages = (pages: Page[]) => {
  const seen = new Set<string>();
  for (const p of pages) {
    // 1. One rung per page. Two rungs on one page is a page whose header cannot name what the reader is looking at.
    expect(p.rungs.length, `page ${p.n} names more than one rung: ${render(pages)}`).toBeLessThanOrEqual(1);
    // 2. Every row on a rung page claims the same rung the page claims. A row that names a different one is a row the
    //    header lies about.
    for (const rr of p.rowRungs) {
      if (p.rungs.length === 1) expect(rr, `page ${p.n} row provenance ${JSON.stringify(rr)} vs page ${JSON.stringify(p.rungs)}: ${render(pages)}`).toEqual(p.rungs);
      else expect(rr, `a strict page carries a row with provenance ${JSON.stringify(rr)}: ${render(pages)}`).toEqual([]);
    }
    // 3. No row served twice across the walk. A repeated row is the walk failing to advance, whatever it promises.
    for (const id of p.ids) {
      expect(seen.has(id), `row ${id} served twice: ${render(pages)}`).toBe(false);
      seen.add(id);
    }
    // 4. An empty page is the end of the list, unless the page itself says a read did not answer (degraded), where
    //    "we do not know" is the honest answer and hasNextPage true is correct.
    if (p.ids.length === 0 && !p.degraded) {
      expect(p.hasNextPage, `page ${p.n} is empty and promises another: ${render(pages)}`).toBe(false);
    }
  }
};

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  process.env.TIER_CONTINUATION_ENABLED = "true";
  state.jobQueries = 0;
  state.poolQueries = 0;
  const jobs = [FT1, FT2];
  state.tables = {
    jobs, jobs_public: jobs, subscriptions: [],
    // No country and no place: the only rung this reader can step is the job type they asked for.
    user_preferences: [{ user_id: "u1", roles: [], experience_level: null, remote_preference: null, locations: [], employment_types: [], categories: [] }],
  };
});
afterEach(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

// Harness self-check, not a cell for any change: a reader whose strict filters match something gets the strict page,
// and the harness has to be able to say so before anything it says about a rung page means anything.
describe("the harness reads a strict page", () => {
  it("serves the strict rows with no rung named and nothing relaxed", async () => {
    const pages = await walk();
    expect(pages).toHaveLength(1);
    expect(pages[0].ids.sort()).toEqual([FT1.id, FT2.id].sort());
    expect(pages[0].rungs).toEqual([]);
    expect(pages[0].hasNextPage).toBe(false);
    expectHonestPages(pages);
  });
});

// A saved country admits worldwide-remote rows, and the other-countries rung reads those rows from its own top.
describe("a rung starts without the rows the walk already served", () => {
  const row = (i: number, o: Record<string, unknown> = {}) => job(UID(4000 + i), {
    title: "Content Writer", category: "writing", location: "Pune, India", country_code: "IN", country: "IN",
    posted_at: new Date(base - i * 3_600_000).toISOString(), ...o,
  });
  const worldwide = { location: "Remote, India", country_code: null, country: null, remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide" };
  const serve = (rows: any[], prefs: Record<string, unknown> = {}) => {
    state.tables = { ...state.tables, jobs: rows, jobs_public: rows, user_preferences: [{ ...state.tables.user_preferences[0], ...prefs }] };
  };
  afterEach(() => { delete process.env.RECOMMENDED_POOL_ROWS; });

  it("serves no page-one row again on a later page", async () => {
    // Two spellings of the picked category: page one shows the exact one first, so its last card is not its oldest row.
    serve(Array.from({ length: 80 }, (_, i) => row(i, { title: "Frontend Developer", category: i % 2 ? "engineering" : "software" })));
    const [first, ...later] = await walk("&location=India&category=engineering", { pageSize: 25, max: 6 });
    expect(later.length).toBeGreaterThan(1);
    expect(later.flatMap((p) => p.ids).filter((id) => first.ids.includes(id))).toEqual([]);
  });

  it("four pages serve distinct rows with no gaps and never more than the page size", async () => {
    // The reviewer's cell (30 Dec 2026): a fixed list walked four pages through the route's own arithmetic, asserting
    // the three ways a walk can lie - a repeat, a gap, or a page bigger than the page size - rather than the page a
    // single cell happens to name.
    const rows = Array.from({ length: 80 }, (_, i) => row(i, { title: "Backend Developer", category: "engineering" }));
    serve(rows);
    const pages = await walk("&category=engineering", { pageSize: 25, max: 4 });
    expect(pages.length, `the walk stopped early: ${render(pages)}`).toBeGreaterThanOrEqual(4);
    for (const p of pages) expect(p.ids.length, `page ${p.n} served more than the page size: ${render(pages)}`).toBeLessThanOrEqual(25);
    expectHonestPages(pages);
    const all = pages.flatMap((p) => p.ids);
    expect(new Set(all).size, `a row was served twice: ${render(pages)}`).toBe(all.length);
    // No gaps: the four pages together are exactly the fixture, every row once.
    expect(all.slice().sort(), `rows were skipped: ${render(pages)}`).toEqual(rows.map((r) => r.id).sort());
  });

  it("within the cap, does not serve a row again on a rung's first page, in the ranked pool or past it", async () => {
    // Every fifth row is worldwide-remote and reads "India": the strict walk serves it, some of them past the cut-down
    // pool. Every fifth row after it is worldwide-remote and reads no country: only the rung can serve it.
    process.env.RECOMMENDED_POOL_ROWS = "25";
    const rows = Array.from({ length: 90 }, (_, i) => row(i, i % 5 === 0 ? worldwide : i % 5 === 1 ? { ...worldwide, location: "Remote" } : {}));
    serve(rows, { locations: ["India"], country: "IN" });
    const pages = await walk("&location=India&category=writing", { pageSize: 10, max: 14 });
    expectHonestPages(pages);
    expect(new Set(pages.flatMap((p) => p.ids)).size, render(pages)).toBe(rows.length);
  });

  // Row 389. Newest first: 15 worldwide-remote rows that only the other-countries rung serves, then 30 Pune rows (every
  // tenth is worldwide-remote too), then the worldwide-remote rows that the place rung serves.
  describe.each([
    { pick: "Finance", below: 40, saved: { locations: ["India"], country: "IN" } },
    { pick: "Logistics/Supply Chain", below: 45, saved: { locations: ["India"], country: "IN" } },
    { pick: "Electrical Engineering", below: 35, saved: {} },
    { pick: "Production/Manufacturing", below: 30, saved: {} },
  ])("$pick with a place", ({ pick, below, saved }) => {
    const rows = Array.from({ length: 45 + below }, (_, i) => row(i, {
      job_function_category: pick,
      ...(i < 15 || i >= 45 ? { ...worldwide, location: "Remote" } : i % 10 === 0 ? { ...worldwide, location: "Remote, Pune" } : {}),
    }));
    let pages: Page[];
    beforeEach(async () => {
      process.env.JOB_FUNCTION_PILL_FILTER_ENABLED = "true";
      serve(rows, saved);
      pages = await walk(`&location=Pune&jobFunctionCategory=${encodeURIComponent(pick)}`, { pageSize: 25, max: 6 });
    });
    afterEach(() => { delete process.env.JOB_FUNCTION_PILL_FILTER_ENABLED; });

    it("serves no id twice in six pages, and serves every row", () => {
      const ids = pages.flatMap((p) => p.ids);
      expect({ served: ids.length, unique: new Set(ids).size }, render(pages)).toEqual({ served: rows.length, unique: rows.length });
    });

    it("closes honestly: the last page says there is no more and repeats nothing", () => {
      const [before, last] = pages.slice(-2);
      expect(last.hasNextPage, render(pages)).toBe(false);
      expect(last.nextCursor).toBeNull();
      expect(last.ids.length).toBeGreaterThan(0);
      expect(last.ids.filter((id) => before.ids.includes(id))).toEqual([]);
    });
  });
});

// Row 215: Work model is read twice, once into the ranker and once into the query. "Open to remote: off" is saved as
// "onsite", and the ranker drops every remote row for it. The page sends the saved value beside the reader's own pick.
describe("the reader's own Work model beats the saved one", () => {
  const onsite = [1, 2, 3].map((n) => job(UID(30 + n), { title: "Frontend Developer", remote: false, remote_scope: "onsite" }));
  const remote = [1, 2, 3].map((n) => job(UID(40 + n), { title: "Frontend Developer", remote: true, remote_scope: "remote" }));
  const ids = (rows: any[]) => rows.map((r) => r.id).sort();
  beforeEach(() => {
    const jobs = [...onsite, ...remote];
    state.tables = { ...state.tables, jobs, jobs_public: jobs, user_preferences: [{ ...state.tables.user_preferences[0], remote_preference: "onsite" }] };
  });

  it.each(["&workModel=remote", "&remoteOnly=true"])("a pick of Remote serves the remote rows (%s)", async (pick) => {
    const pages = await walk(`&remotePreference=onsite${pick}`);
    expect(pages[0].ids.sort(), render(pages)).toEqual(ids(remote));
    expect(pages[0].rungs).toEqual([]);
  });

  it("a clear serves both kinds", async () => {
    const pages = await walk("&workModel=all");
    expect(pages[0].ids.sort(), render(pages)).toEqual(ids([...onsite, ...remote]));
  });

  it("with no pick, the saved value still decides", async () => {
    const pages = await walk("&remotePreference=onsite");
    expect(pages.flatMap((p) => p.ids).sort(), render(pages)).toEqual(ids(onsite));
  });

  it("a pick of On-site still widens for a reader who saved no limit", async () => {
    state.tables.user_preferences[0].remote_preference = "any";
    const pages = await walk("&remotePreference=any&workModel=onsite");
    expect(pages[0].ids.sort(), render(pages)).toEqual(ids(onsite));
    expect(pages.flatMap((p) => p.ids).sort(), render(pages)).toEqual(ids([...onsite, ...remote]));
  });
});

// The empty-page gate (main, 25 Dec 2026, from the owner's "jobright jaisa filter aur feed chahiye"): a page one that
// serves nothing is not an honest empty state, it is a broken feed - the reader set a filter, the corpus has rows one
// rung away, and the page answers nothing. The gate already stepped the ladder for a place; a job type with no
// inventory is the same page and got the bare empty list.
describe("page one that serves nothing steps the ladder", () => {
  it("serves the job-type rung instead of an empty list when no place is set", async () => {
    // The reader asks for contract roles; every row in the corpus is full-time. Strict read: nothing.
    const pages = await walk("&jobType=contract");
    expect(pages[0].ids.length, `page one served nothing: ${render(pages)}`).toBeGreaterThan(0);
    // And it is the rung that answers, named on the page, with its rows claiming the same rung.
    expect(pages[0].rungs).toEqual(["job_type"]);
    expect(pages[0].labels).toEqual(["Job type"]);
    expectHonestPages(pages);
  });
});

// A pick made from the job-function sheet is the reader's own category, so it needs a category rung (25 Dec 2026).
//
// The ladder knew only the legacy `category` parameter. A sheet pick is not that parameter: it is a column predicate
// applied by `applyJobFunctionDirect`, and `planRungs` was not even asked for the category rung when the pick came
// from the sheet. Measured on the live feed: `jobFunctionCategory=Product&countryCode=IN&datePosted=24h` answered an
// empty page over 10,126 active Product jobs with `relaxed: null` - a page that could neither fall back nor say why.
//
// The corpus below is that shape without the date filter: every Product row is outside the reader's country, and the
// row one rung away is a Sales row inside it. Strict read: nothing. The category rung has to find that row, name
// itself, and say on the row that it gave way.
describe("a job-function pick has a rung of its own", () => {
  const PRODUCT_US = job(UID(11), {
    title: "Product Manager", location: "San Francisco, United States", country_code: "US", country: "US",
    job_function_category: "Product", job_function_section: "Product Management",
  });
  const SALES_IN = job(UID(12), {
    title: "Account Executive", location: "Bengaluru, India", country_code: "IN", country: "IN",
    job_function_category: "Sales", job_function_section: "Inside Sales",
  });

  beforeEach(() => {
    process.env.JOB_FUNCTION_PILL_FILTER_ENABLED = "true";
    const jobs = [PRODUCT_US, SALES_IN];
    state.tables = {
      jobs, jobs_public: jobs, subscriptions: [],
      user_preferences: [{ user_id: "u1", roles: [], experience_level: null, remote_preference: null, locations: [], employment_types: [], categories: [] }],
    };
  });
  afterEach(() => { delete process.env.JOB_FUNCTION_PILL_FILTER_ENABLED; });

  it("steps the job_function rung instead of answering an empty page with nothing to say", async () => {
    // A resolved pick with no rows of its own is not a typo: the reader asked for something real and the corpus is
    // thin, so the page widens one rung and says which one. It is the job_function rung, not the legacy category one -
    // the rung that gives way has to be the filter the reader actually set, or the row's pill names a filter he never
    // used, and `?category=` would lose its own path (25 Dec 2026, main: the two are separate rungs).
    const pages = await walk("&jobFunctionCategory=Product&countryCode=IN");
    expect(pages[0].ids.length, `page one served nothing: ${render(pages)}`).toBeGreaterThan(0);
    expect(pages[0].ids).toEqual([SALES_IN.id]);
    // The page says which filter gave way, and the row says the same thing.
    expect(pages[0].rungs).toEqual(["job_function"]);
    expect(pages[0].labels).toEqual(["Job function"]);
    expect(pages[0].rowRungs).toEqual([["job_function"]]);
    expectHonestPages(pages);
  });

  it("serves the strict page, with no rung named, while the pick still has rows", async () => {
    const jobs = [PRODUCT_US, job(UID(13), {
      title: "Product Manager", location: "Bengaluru, India", country_code: "IN", country: "IN",
      job_function_category: "Product", job_function_section: "Product Management",
    }), SALES_IN];
    state.tables = { ...state.tables, jobs, jobs_public: jobs };
    const pages = await walk("&jobFunctionCategory=Product&countryCode=IN");
    expect(pages[0].ids).toEqual([UID(13)]);
    expect(pages[0].rungs).toEqual([]);
    expectHonestPages(pages);
  });
});

// Item 3.7 (26 Dec 2026): the rung that served 17 rows ended the feed with rows still in it.
describe("a rung keeps its walk until its own read runs dry", () => {
  const at = (hours: number) => new Date(base - hours * 36e5).toISOString();
  const india = { location: "Pune, India", country_code: "IN", country: "IN" };
  const serve = (jobs: any[], prefs: Record<string, unknown> = {}) => {
    state.tables = { ...state.tables, jobs, jobs_public: jobs, user_preferences: [{ ...state.tables.user_preferences[0], ...prefs }] };
  };

  it("continues a short relaxed page at the rung's own anchor", async () => {
    // Every third row reads "Pune, India" and carries US: the read returns it, the admission filter drops it.
    const rows = Array.from({ length: 90 }, (_, i) =>
      job(UID(100 + i), { title: "Backend Developer", ...india, ...(i % 3 === 0 ? { country_code: "US", country: "US" } : {}), posted_at: at(i) }));
    serve([job(UID(99), { title: "Content Writer", category: "writing", ...india }), ...rows], { locations: ["India"], country: "IN" });
    const pages = await walk("&location=India&category=writing", { pageSize: 25, max: 12 });
    expectHonestPages(pages);
    expect(pages.flatMap((p) => p.ids), render(pages)).toHaveLength(1 + 60);
    expect(pages.at(-1)!.hasNextPage).toBe(false);
  });

  // Row 271: the cap took these rows off a page and the cursor then moved past them, so the feed ended without them.
  it.each([[2, "half the jobs from two employers"], [6, "half the jobs from six employers"], [1, "half the jobs from one employer"]])(
    "serves every matching job, and three to an employer on each page (%s: %s)",
    async (big) => {
      const rows = Array.from({ length: 150 }, (_, i) => {
        const co = i % 2 ? `big${((i - 1) / 2) % big}` : `co${i}`;
        return job(UID(300 + i), { title: "Content Writer", category: "writing", ...india, company: co, company_id: co, posted_at: at(i) });
      });
      serve(rows);
      const pages = await walk("&location=India&category=writing", { pageSize: 25, max: 60 });
      expectHonestPages(pages);
      expect(pages.flatMap((p) => p.ids), render(pages)).toHaveLength(150);
      const employer = new Map(rows.map((r: any) => [r.id, r.company_id]));
      for (const p of pages) {
        const count = new Map<string, number>();
        for (const id of p.ids) count.set(employer.get(id)!, (count.get(employer.get(id)!) ?? 0) + 1);
        expect(Math.max(0, ...count.values()), render(pages)).toBeLessThanOrEqual(3);
      }
      expect(pages.at(-1)!.nextCursor).toBeNull();
    },
    30000,
  );

  // The held list is full long before these walks end. Nothing may be lost for that, wherever the employer's jobs are.
  const writers = (n: number, employer: (i: number) => string | null) => Array.from({ length: n }, (_, i) =>
    job(UID(300 + i), { title: "Content Writer", category: "writing", ...india, company: employer(i) ?? `co${i}`, company_id: employer(i) ?? `co${i}`, posted_at: at(i) }));
  /** The walk as the page makes it: the page number goes up with the cursor, and it stops when a page promises no other. Each row once, three to an employer a page. */
  const walkAll = async (rows: any[], beforePage: (held: number) => void = () => {}, saved = "") => {
    serve(rows, saved ? state.tables.user_preferences[0] : {});
    const employer = new Map(rows.map((r: any) => [r.id, r.company_id]));
    const ids: string[] = [];
    let cursor: string | null = null;
    let peak = 0;
    let page = 1;
    for (let n = 0; n < 400; n++) {
      beforePage(cursor ? parseFeedTailCursor(cursor)?.held?.length ?? 0 : 0);
      const p: Awaited<ReturnType<typeof onePage>> = await onePage("&location=India&category=writing", cursor, 25, page);
      if (p.body.error) continue; // a failed page is asked for again, with the same cursor
      const count = new Map<string, number>();
      for (const id of p.ids) count.set(employer.get(id)!, (count.get(employer.get(id)!) ?? 0) + 1);
      // A page whose own read did not answer shows the pool's rows again, as it does today: those can break the limit.
      if (!p.degraded) expect(Math.max(0, ...count.values())).toBeLessThanOrEqual(3);
      ids.push(...p.ids);
      if (!p.hasNextPage) break;
      // An answer that promises more and carries no cursor asks for the same page again.
      if (p.nextCursor && p.nextCursor !== cursor) page++;
      cursor = p.nextCursor ?? cursor;
      peak = Math.max(peak, parseFeedTailCursor(cursor!)?.held?.length ?? 0);
    }
    return { missing: rows.filter((r: any) => !ids.includes(r.id)).length, repeated: ids.length - new Set(ids).size, peak };
  };
  it.each([
    ["70% of 450 jobs from one employer", 450, 500, (i: number) => (i % 10 < 7 ? "big" : null)],
    ["90% of 300 jobs from one employer", 300, 500, (i: number) => (i % 10 ? "big" : null)],
    ["260 jobs in a row from one employer, first in the list", 300, 500, (i: number) => (i < 260 ? "big" : null)],
    ["260 jobs in a row from one employer, inside the list", 320, 500, (i: number) => (i >= 30 && i < 290 ? "big" : null)],
    ["500 jobs over a pool of 125, 70% from one employer", 500, 25, (i: number) => (i % 10 < 7 ? "big" : null)],
  ])("serves every matching job once when more are held back than it can name or find (%s)", async (_name, n, pool, employer) => {
    process.env.RECOMMENDED_POOL_ROWS = String(pool);
    try {
      const { missing, repeated, peak } = await walkAll(writers(n, employer));
      expect({ missing, repeated }).toEqual({ missing: 0, repeated: 0 });
      expect(peak).toBeLessThanOrEqual(FEED_TAIL_HELD_MAX);
    } finally { delete process.env.RECOMMENDED_POOL_ROWS; }
  }, 90000);

  it("serves a held job that newer jobs pushed out of the pool", async () => {
    process.env.RECOMMENDED_POOL_ROWS = "25"; // and the 100 rows that a country read adds
    const rows = writers(100, (i) => (i % 2 ? "big" : null));
    const newer = Array.from({ length: 200 }, (_, i) =>
      job(UID(900 + i), { title: "Content Writer", category: "writing", ...india, company: `new${i}`, company_id: `new${i}`, posted_at: at(-1 - i) }));
    let arrived = false;
    try {
      const { missing } = await walkAll(rows, (held) => {
        if (held < 30 || arrived) return;
        arrived = true;
        serve([...newer, ...rows]);
      });
      expect([arrived, missing]).toEqual([true, 0]);
    } finally { delete process.env.RECOMMENDED_POOL_ROWS; }
  }, 30000);

  // 100 jobs, half from one employer. 200 newer ones push the held jobs out of the pool, whose reads are 60 rows, and 100
  // more where the eligibility clause is left to the filter after the read.
  const pushOut = async (qs: string, failFirst: boolean) => {
    process.env.RECOMMENDED_POOL_ROWS = "60";
    const rows = writers(100, (i) => (i % 2 ? "big" : null));
    const newer = Array.from({ length: 200 }, (_, i) =>
      job(UID(900 + i), { title: "Content Writer", category: "writing", ...india, company: `new${i}`, company_id: `new${i}`, posted_at: at(-1 - i) }));
    let arrived = false;
    let failed = 0;
    state.reads = [];
    try {
      const { missing } = await walkAll(rows, (held) => {
        if (held >= 15 && !arrived) { arrived = true; state.reads = []; serve([...newer, ...rows], state.tables.user_preferences[0]); }
        state.failRead = failFirst ? (size) => (size === 200 && failed === 0 && ++failed ? "no row list" : false) : null;
      }, qs);
      return { arrived, missing, failed };
    } finally { state.failRead = null; delete process.env.RECOMMENDED_POOL_ROWS; }
  };

  it("a recovery read that answers with no row list is unknown, and the held jobs stay", async () => {
    expect(await pushOut("", true)).toEqual({ arrived: true, missing: 0, failed: 1 });
  }, 30000);

  it.each([[12], [22]])("a read below the cursor that fails on both tries loses nothing on page %s", async (failOn) => {
    let asked = 0;
    let failed = 0;
    try {
      const { missing } = await walkAll(writers(300, (i) => (i % 10 ? "big" : null)), () => {
        asked++;
        state.failRead = asked === failOn ? (size) => (size === 26 && ++failed ? "error" : false) : null;
      });
      expect([failed, missing]).toEqual([2, 0]);
    } finally { state.failRead = null; }
  }, 60000);

  // Row 270: the first read of the pool fails, so the plain read answers "pool-timeout". No resume, so no job has a score.
  describe("a slow page is ranked by the saved role", () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      job(UID(500 + i), { title: i % 2 ? "Content Writer" : "Account Executive", category: "marketing", ...india, company: `s${i}`, company_id: `s${i}`, posted_at: at(i) }));
    const newest = rows.map((r) => r.id);
    const writers = rows.filter((r: any) => r.title === "Content Writer").map((r) => r.id);
    const saved = { roles: ["Content Writer"] };
    let slow = 0;
    const slowPage = () => { slow = 0; state.failRead = (size) => (size >= 200 && slow < 2 && ++slow ? "error" : false); };
    afterEach(() => { state.failRead = null; });

    it("puts the jobs that match it first, then the other jobs, each newest first", async () => {
      serve(rows, saved);
      slowPage();
      const page = await onePage("&location=India", null, 50);
      expect([page.degraded, new Set(page.body.jobs.map((j: any) => j.matchScore))]).toEqual(["pool-timeout", new Set([null])]);
      expect(page.ids).toEqual([...writers, ...newest.filter((id) => !writers.includes(id))].slice(0, 50));
    });

    it("serves the jobs that a healthy first page serves", async () => {
      serve(rows, saved);
      const healthy = await onePage("&location=India", null, 25);
      slowPage();
      const page = await onePage("&location=India", null, 25);
      expect([healthy.degraded, page.degraded]).toEqual([null, "pool-timeout"]);
      expect(page.ids).toEqual(healthy.ids);
    });

    it("stays newest first for a reader with no saved role, as the healthy page does", async () => {
      serve(rows);
      slowPage();
      const page = await onePage("&location=India", null, 25);
      expect([page.degraded, page.ids]).toEqual(["pool-timeout", newest.slice(0, 25)]);
    });

    it("loses and repeats no job on the pages after it", async () => {
      serve(rows, saved);
      slowPage();
      const pages = await walk("&location=India", { pageSize: 25, max: 12 });
      expect(pages[0].degraded).toBe("pool-timeout");
      expect(pages.flatMap((p) => p.ids).sort(), render(pages)).toEqual([...newest].sort());
    });
  });

  // Row 279: 40 strict jobs, then 60 that only a rung serves. On one page the pool read spends the whole budget.
  describe("a page that the ladder budget cut short is not the end of the list", () => {
    const rows = [...writers(40, () => null), ...Array.from({ length: 60 }, (_, i) =>
      job(UID(700 + i), { title: "Backend Developer", ...india, company: `eng${i}`, company_id: `eng${i}`, posted_at: at(200 + i) }))];
    let spent = 0;
    const cutNextPage = () => { spent = 0; state.failRead = (size) => { if (size >= 200) spent ||= 5000; return false; }; };
    beforeEach(() => { spent = 0; const now = Date.now.bind(Date); vi.spyOn(Date, "now").mockImplementation(() => now() + spent); });
    afterEach(() => { state.failRead = null; vi.restoreAllMocks(); });

    it.each([["page one, short", 1, 10], ["the first page past the strict jobs", 2, 10], ["a page inside a rung", 3, 40]])("the cursor walk loses nothing (%s)", async (_name, cutOn, strict) => {
      let asked = 0;
      let cut = 0;
      const { missing, repeated } = await walkAll([...rows.slice(0, strict), ...rows.slice(40)], () => {
        cut ||= spent;
        state.failRead = null;
        spent = 0;
        if (++asked === cutOn) cutNextPage();
      });
      expect({ cut: cut || spent, missing, repeated }).toEqual({ cut: 5000, missing: 0, repeated: 0 });
    }, 30000);

    it("a page asked for by its number hands back the last row it served", async () => {
      serve(rows);
      cutNextPage();
      const page = await onePage("&location=India&category=writing", null, 25, 2);
      expect([spent, page.ids.length, page.hasNextPage]).toEqual([5000, 15, true]);
      expect(parseFeedTailCursor(page.nextCursor!)).toMatchObject({ id: page.ids.at(-1) });
    }, 30000);
  });

  it.each([["one read", ""], ["two arms", "true"]])("the recovery read asks for the rows the pool read asks for, below it (%s)", async (_name, flag) => {
    if (flag) process.env.CM_COUNTRY_EQUALITY_ONLY = flag;
    try {
      state.tables.user_preferences = [{ ...state.tables.user_preferences[0], locations: ["India"], country: "IN" }];
      expect(await pushOut("saved", false)).toMatchObject({ arrived: true, missing: 0 });
      // The predicates, without the keyset and without the bound that a full country arm puts on the remote arm.
      // Two helpers, because one of them returns an array and the other a string, and a caller that confused them threw
      // a TypeError before asserting anything (30 Dec 2026). `clausesOf` is the predicate set; `shape` is the same set
      // joined, for use as a Set key.
      const clausesOf = (calls: string[]) =>
        calls.filter(
          (c) =>
            !c.startsWith('gte(["posted_at"') &&
            !/^(or|not)\(\["posted_at\.lt\./.test(c) &&
            !/^or\(\["and\(posted_at\.is\.null/.test(c),
        );
      const shape = (calls: string[]) => clausesOf(calls).sort().join("\n");
      // A REGRESSION GUARD, not a cell for the eligibility change (30 Dec 2026). It is green on the build before the
      // change and must stay green after it, so a red here is a break, not a to-do.
      //
      // It used to compare two sets selected by SIZE - every read of 200 against every read of 160 - and exact
      // equality. Both halves of that broke the moment a rung read's window grew: the other-countries rung takes the
      // no-anchor branch (route.ts:4182-4188, it has a complement), its window went from 60 rows to 160
      // (25 + 1 + 34 served names + 100 overfetch), and it landed in the class the pool read was selected by. No
      // clause-shape selector can separate it either: SAVED_COUNTRY_REMOTE_ARM_CLAUSE is literally "remote.eq.true",
      // the same clause the rung's worldwideOnly arm carries, and the rung's country_code comes through the
      // eligibility prefilter's own disjunction. A selector that cannot tell the reads apart will keep failing on
      // changes that are correct.
      //
      // So the assertion is per read and one-directional, which is what the title says: every clause the recovery read
      // asks for, other than the eligibility ones, is asked for by some other read on the page. The eligibility clauses
      // are excluded because this change deliberately makes the POOL read drop them - a guard that redded when a pool
      // read lost a clause would red on the fix itself.
      const isEligibilityClause = (c: string) => c.includes("remote_eligibility");
      const recoveryReads = state.reads.filter((r) => r.size === 200);
      expect(recoveryReads.length, "no recovery read was selected, so this cell would prove nothing").toBeGreaterThan(0);
      const recovery = new Set(recoveryReads.map((r) => shape(r.calls)));
      expect(recovery.size).toBe(flag ? 2 : 1);
      for (const rec of recoveryReads) {
        const clauses = clausesOf(rec.calls).filter((c) => !isEligibilityClause(c));
        const matched = state.reads.some(
          (other) => other !== rec && clauses.every((c) => clausesOf(other.calls).includes(c)),
        );
        expect(matched, `no other read asks for every clause the recovery read asks for: ${clauses.join(" | ")}`).toBe(
          true,
        );
      }
    } finally { delete process.env.CM_COUNTRY_EQUALITY_ONLY; }
  }, 30000);

  it.each([["while it holds jobs back", 1], ["while it serves the held jobs", -1]])("a pool read that fails %s loses none", async (_name, direction) => {
    let failed = 0;
    let before = 0;
    try {
      const { missing } = await walkAll(writers(150, (i) => (i % 2 ? "big" : null)), (held) => {
        // Every read of the pool's size fails, for two pages.
        state.failRead = held > 10 && (held - before) * direction >= 0 && failed < 2 ? (size) => size >= 200 && "error" : null;
        if (state.failRead) failed++;
        before = held;
      });
      expect([failed, missing]).toEqual([2, 0]);
    } finally { state.failRead = null; }
  }, 60000);

  it("the route accepts the largest cursor it can mint: every held name and every served one", async () => {
    // 25 newer rows that no cursor names, then FEED_TAIL_HELD_MAX held rows. A refused cursor reads as no cursor and
    // serves the 25. The fixture is built from the constant, not from the number it held when this was written: it was
    // 225 rows and 200 held names, so the assertion followed the cap when the cap moved and the fixture did not.
    const rows = Array.from({ length: 25 + FEED_TAIL_HELD_MAX }, (_, i) =>
      job(UID(300 + i), { title: "Content Writer", category: "writing", ...india, company: `co${i}`, company_id: `co${i}`, posted_at: at(i) }));
    serve(rows);
    const held = rows.slice(25);
    const position = { at: "2020-01-01T00:00:00.123456+00:00", id: UID(1) };
    const served = Array.from({ length: FEED_TAIL_SERVED_MAX }, (_, i) => servedKey(`served-${i}`));
    const largest = await signFeedTailCursor({ ...position, served, held: held.map((r: any) => servedKey(r.id)) }, feedCursorSecret());
    expect(parseFeedTailCursor(largest)!.held).toHaveLength(FEED_TAIL_HELD_MAX);
    const page = await onePage("&location=India&category=writing", largest, 25);
    expect(page.ids).toEqual(held.slice(0, 25).map((r: any) => r.id));
    expect(page.hasNextPage).toBe(true);
    // The page after it is minted from this one: the same position and the held rows that are left.
    expect(parseFeedTailCursor(page.nextCursor!)).toMatchObject({ ...position, held: held.slice(25).map((r: any) => servedKey(r.id)) });
    // The served names are NOT `served` unchanged: the cursor is handed 400 names, the page serves 25 more, the union is
    // 425, and the cap keeps the NEWEST 400 - so the 25 oldest of the input drop out and the page's 25 stay. Asserted on
    // the data, three ways, rather than by calling `servedNames`: that function is the line this card changes, and an
    // expectation computed with it would move with a revert and prove nothing. Revert `slice(-MAX)` to `slice(0, MAX)`
    // and the first assertion below fails, because the names this page just served stop riding the cursor - which is the
    // property the card exists for (30 Dec 2026; the cell was green at ae8adf90 and red at 7dabd79e).
    const mintedServed = parseFeedTailCursor(page.nextCursor!)!.served ?? [];
    for (const id of held.slice(0, 25).map((r: any) => r.id))
      expect(mintedServed, "a name this page just served does not ride the cursor").toContain(servedKey(id));
    for (const name of served.slice(0, 25))
      expect(mintedServed, "the oldest of the input survived the cap, which is the rule this card replaces").not.toContain(name);
    expect(mintedServed).toHaveLength(FEED_TAIL_SERVED_MAX);
    const refused = await onePage("&location=India&category=writing", `${largest.slice(0, -1)}${largest.endsWith("0") ? "1" : "0"}`, 25);
    expect(refused.ids).toEqual(rows.slice(0, 25).map((r: any) => r.id));
  }, 30000);

  it("obeys the per-company cap on every page of the rung", async () => {
    const rows = Array.from({ length: 40 }, (_, i) =>
      job(UID(100 + i), { title: "Backend Developer", ...india, company: `Co ${i % 2}`, company_id: `co_${i % 2}`, posted_at: at(i) }));
    serve([job(UID(99), { title: "Content Writer", category: "writing", ...india }), ...rows]);
    const pages = await walk("&location=India&category=writing", { pageSize: 25, max: 30 });
    expectHonestPages(pages);
    // The id parity is the company: a Free reader's payload masks the name.
    for (const p of pages.slice(1)) for (const c of [0, 1])
      expect(p.ids.filter((id) => Number(id.slice(-3)) % 2 === c).length, render(pages)).toBeLessThanOrEqual(3);
    // Three full reads and one short one. The cap shortens a short read too, and that is the end (owner, 17 Dec).
    expect(pages.flatMap((p) => p.ids), render(pages)).toHaveLength(1 + 4 * 6);
  });

  it("starts a rung without the rows the ranked page already served", async () => {
    // The company cap puts Co A's fourth row last on page one, so the place rung's anchor sits above Co B's served row.
    const cos = ["A", "A", "A", "A", "B"];
    const rows = cos.map((c, i) => job(UID(200 + i), { title: "Frontend Developer", ...india, location: "Bengaluru, India", company: `Co ${c}`, company_id: `co_${c}`, posted_at: at(i) }));
    serve([...rows, job(UID(210), { title: "Frontend Developer", ...india, posted_at: at(9) })]);
    const pages = await walk("&location=Bengaluru&countryCode=IN", { pageSize: 25 });
    expectHonestPages(pages);
    expect(pages.flatMap((p) => p.ids)).toHaveLength(6);
  });
});

// The complement the ROUTE asks for, not the one the function can build (30 Dec 2026).
//
// `rungNullComplement.test.ts` pins `negateClause` itself and always passes it a predicate, so it cannot see whether
// the route's own call site still does: reverting `applyStrictExclusion` to the bare `negateClause(clause)` leaves
// every one of those cells green while the feed goes back to serving NULL-dimension rows to nobody. This cell walks the
// real route over a row whose relaxed column is NULL and asserts the row is on the page, so the call site is what it
// pins. Mutation that must red it and nothing else: `negateClause(clause, () => true)` -> `negateClause(clause, () => false)`
// at the generic-dimension arm of `applyStrictExclusion` (route.ts).
describe("the rung's complement the route actually composes", () => {
  it("serves a row whose job_type is NULL, on the rung that gave the job type away", async () => {
    const nullType = job(UID(9001), {
      title: "Contract Analyst", job_type: null, location: "Pune, India", country_code: "IN", country: "IN",
      posted_at: new Date(base + 3 * DAY).toISOString(),
    });
    const rows = [FT1, FT2, nullType];
    state.tables = { ...state.tables, jobs: rows, jobs_public: rows };
    // The reader asks for contract roles and the corpus states full-time and one row states nothing, so the strict pool
    // is empty and the job-type rung is the only read that can answer.
    const pages = await walk("&jobType=contract", { pageSize: 25, max: 3 });
    const ids = pages.flatMap((p) => p.ids);
    expect(pages[0].rungs, `page one is not the job-type rung: ${render(pages)}`).toEqual(["job_type"]);
    expect(ids, `a NULL job_type is in neither the strict read nor its rung: ${render(pages)}`).toContain(nullType.id);
  });
});

// The ranked walk's position (31 Dec 2026). The cursor used to be an offset into the ranked pool, and that list changes
// under it: a page scores only as far as it needs, so each page sorted a longer prefix than the last. These cells hold
// the three things a reader sees when a position is spent in a list it was not minted in: a job no page shows, a job
// shown twice in a list that ends, and a list that starts again instead of ending.
describe("the ranked walk stands on the rows it has shown", () => {
  const ago = (hours: number) => new Date(base - hours * 3_600_000).toISOString();
  const row = (i: number, o: Record<string, unknown> = {}) => job(UID(9000 + i), {
    title: "Frontend Developer", location: "Pune, India", country_code: "IN", country: "IN", posted_at: ago(i), ...o,
  });
  const serve = (rows: any[]) => { state.tables = { ...state.tables, jobs: rows, jobs_public: rows }; };
  const idsOf = (rows: any[]) => rows.map((r) => String(r.id)).sort();
  /** What the walk served: how many rows, how many different ones, and which rows of the list no page showed. */
  const tally = (pages: Page[], rows: any[]) => {
    const ids = pages.flatMap((p) => p.ids);
    return { served: ids.length, unique: new Set(ids).size, neverServed: idsOf(rows).filter((id) => !ids.includes(id)) };
  };
  const onceEach = (rows: any[]) => ({ served: rows.length, unique: rows.length, neverServed: [] });

  afterEach(() => { delete process.env.RECOMMENDED_POOL_ROWS; delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED; });

  /** A reader with a resume, so every row has a score, over a list where one employer holds half of the best rows. */
  const scoredList = () => {
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    const rows = Array.from({ length: 60 }, (_, i) => row(i, {
      ...(i % 2 === 0 ? { company: "Bulk", company_id: "co_bulk" } : {}),
      skills: i % 2 === 0 || i > 40 ? ["react", "typescript"] : ["python"],
      experience_years_min: i % 3 === 0 ? 3 : 8,
    }));
    serve(rows);
    Object.assign(state.tables, {
      user_preferences: [{ ...state.tables.user_preferences[0], roles: ["Frontend Developer"] }],
      onboarding_resume_profiles: [{ user_id: "u1", parse_status: "parsed", source_storage_path: "resumes/u1.pdf", profile: { jobTitles: ["Senior Frontend Developer"], skills: ["React", "TypeScript"], preferredRoles: ["Frontend Developer"], education: [], yearsOfExperience: 6, location: null } }],
      onboarding_resume_uploads: [{ user_id: "u1", storage_path: "resumes/u1.pdf" }],
    });
    return rows;
  };

  it("skips no job at a page boundary: the ranked pages show every job of the pool", async () => {
    const rows = scoredList();
    const pages = await walk("", { pageSize: 10, max: 30 });
    expect((pages[0] as any).body.jobs.every((j: any) => typeof j.matchScore === "number"), "the list is scored").toBe(true);
    // Only the pages before the walk leaves the ranked pool: a job that a later part of the list shows was still skipped here.
    const crossing = pages.findIndex((p: any) => p.body.orderDepth === "past-ranked-pool");
    const ranked = crossing < 0 ? pages : pages.slice(0, crossing);
    expect(tally(ranked, rows), render(ranked)).toEqual(onceEach(rows));
  }, 30000);

  it("shows no job twice in a filtered list that closes", async () => {
    // A country is sent as `countryCode`, which ranks and does not page like the other filters, so this is the ranked walk.
    const rows = Array.from({ length: 53 }, (_, i) => row(i));
    serve(rows);
    const pages = await walk("&countryCode=IN", { pageSize: 25, max: 12 });
    expect(pages.at(-1)!.hasNextPage, render(pages)).toBe(false);
    expect(pages.at(-1)!.nextCursor).toBeNull();
    expect(tally(pages, rows), render(pages)).toEqual(onceEach(rows));
  });

  it.each([
    { name: "a list that fits in the pool", count: 60, pool: 100 },
    { name: "a list that ends exactly on a page and on the pool", count: 100, pool: 100 },
    { name: "a list longer than the pool", count: 90, pool: 25 },
  ])("a guest's walk ends instead of starting again: $name", async ({ count, pool }) => {
    process.env.RECOMMENDED_POOL_ROWS = String(pool);
    // Two undated jobs: they sort last, below every dated one.
    const rows = Array.from({ length: count }, (_, i) => row(i, i >= count - 2 ? { posted_at: null } : {}));
    serve(rows);
    const pages = await walk("", { pageSize: 10, max: 40, guest: true });
    expect(pages.slice(1).flatMap((p) => p.ids).filter((id) => pages[0].ids.includes(id)), `page one came back: ${render(pages)}`).toEqual([]);
    expect(tally(pages, rows), render(pages)).toEqual(onceEach(rows));
    expect(pages.at(-1)!.nextCursor).toBeNull();
    expect(pages.at(-1)!.hasNextPage).toBe(false);
  });

  it("jobs that arrive while the reader scrolls neither repeat nor hide a job", async () => {
    process.env.RECOMMENDED_POOL_ROWS = "50";
    const rows = Array.from({ length: 80 }, (_, i) => row(i));
    const first = [...rows];
    serve(rows);
    const pages = await walk("", { pageSize: 10, max: 40, guest: true, between: (n) => { if (n <= 12) rows.unshift(row(200 + n, { posted_at: ago(-n) })); } });
    const ids = pages.flatMap((p) => p.ids);
    expect(new Set(ids).size, render(pages)).toBe(ids.length);
    expect(idsOf(first).filter((id) => !ids.includes(id)), render(pages)).toEqual([]);
    expect(pages.at(-1)!.hasNextPage, render(pages)).toBe(false);
  });

  it("a cursor minted before this change, which names fewer rows than it counts, still pages forward and ends", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(i));
    serve(rows);
    const first = await onePage("", null, 10);
    const position = parseRankedFeedCursor(first.nextCursor)!;
    let cursor: string | null = await signRankedFeedCursor({ ...position, served: [] }, feedCursorSecret());
    const ids: string[] = [...first.ids];
    for (let i = 0; cursor && i < 20; i++) {
      const p: Page = await onePage("", cursor, 10);
      ids.push(...p.ids);
      cursor = p.nextCursor;
    }
    expect(cursor).toBeNull();
    expect([...ids].sort()).toEqual(idsOf(rows));
  });
});
