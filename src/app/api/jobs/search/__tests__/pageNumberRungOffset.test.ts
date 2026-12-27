// A page-number request past the strict set used to serve the same window on every page (row 273).
//
// Measured live on de09ba22df8a, country_code=IN + category=writing, pageSize 25: pages 1-6 strict, page 7 = 16 strict
// rows + the rung's top 9, and then pages 8, 9 and 10 came back identical id for id, while the relaxed set still had
// rows left. The rung read started at the relaxed set's own top every time, because a page-number request carries no
// anchor - so every page past the strict set re-served a window the earlier pages had already given, and that window
// can hold strict rows as well (the same shape as row 271's seven repeats).
//
// The contract this file protects: a cursor-less page asks for a position, so the rung read is anchored at the strict
// set's last row - the row the cursor path would have stopped on - and offset by the rows the pages before it already
// served. When that anchor cannot be established the page ends instead of repeating a window it has already served.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

afterEach(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, any>,
  countReads: 0,
  countFails: false,
  rungHangs: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    let countMode: string | null = null;
    let byCategory = false;
    const run = () => {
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
      // The count is the set's size, not the window's: PostgREST counts the filtered rows and then applies the range.
      const total = data.length;
      if (range) data = data.slice(range[0], range[1] + 1);
      else if (limit !== null) data = data.slice(0, limit);
      if (countMode) {
        state.countReads += 1;
        if (state.countFails) return { data: null, count: null, error: { message: "count unavailable", code: "XX000" } };
        return { data, count: total, error: null };
      }
      return { data, count: null, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => (state.rungHangs && table.startsWith("jobs") && !byCategory ? new Promise(() => {}) : Promise.resolve(run())).then(res, rej);
        if (prop === "select") return (_cols: string, opts?: { count?: string }) => ((countMode = opts?.count ?? null), b);
        if (prop === "eq") return (c: string, v: unknown) => ((byCategory ||= c === "category"), preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => ((byCategory ||= c === "category"), preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "gte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "not") return (c: string, op: string, v: string) => (preds.push((r) => !(op === "ilike" && String(r[c] ?? "").toLowerCase().includes(v.replace(/^%|%$/g, "").toLowerCase()))), b);
        if (prop === "or") return (expr: string) => ((byCategory ||= expr.includes("category")), preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "limit") return (n: number) => ((limit = n), b);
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
const sid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const rid = (i: number) => `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
// 30 rows carry the reader's own category and are the newest in the corpus: the strict set, newest first.
const STRICT_ROWS = Array.from({ length: 30 }, (_, i) => mk(sid(i), { posted_at: new Date(NOW - i * 60_000).toISOString() }));
// 40 rows carry another category and are older than every strict row, so they are the continuation the rungs serve
// once the strict set ends: rid(0) is the newest row below the strict set's last row.
const RUNG_ROWS = Array.from({ length: 40 }, (_, i) => mk(rid(i), {
  category: "sales", title: "Account Executive", posted_at: new Date(NOW - (100 + i) * 60_000).toISOString(),
}));
const STRICT_IDS = STRICT_ROWS.map((r) => r.id);
// A second rung's worth of rows: the reader's own category, another country. They are served only once the country is
// cleared, and they are what a page-number walk used to restart at their own top.
const FOREIGN_ROWS = Array.from({ length: 30 }, (_, i) => mk(rid(500 + i), {
  // Worldwide-open, because that is what the country rung actually serves: it drops anything restricted or on-site
  // (route.ts, the `other_countries` filter), so an on-site US row would leave that rung empty and this fixture would
  // never exercise a second rung at all.
  country_code: "US", location: "Remote (Worldwide)", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide",
  posted_at: new Date(NOW - (200 + i) * 60_000).toISOString(),
}));

let search: (r: Request) => Promise<Response>;
const get = (qs: string) => search(new Request(`http://localhost/api/jobs/search?${qs}`, { headers: { Authorization: "Bearer tok-in" } }));
const ids = (body: any) => (body.jobs || []).map((j: any) => j.id);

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
  state.countReads = 0;
  state.countFails = false;
  state.rungHangs = false;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
    jobs: [...STRICT_ROWS, ...RUNG_ROWS],
    jobs_public: [...STRICT_ROWS, ...RUNG_ROWS],
  };
});

const QS = "category=engineering&country_code=IN&pageSize=25";

describe("a page-number request past the strict set (row 273)", () => {
  it("page two's tail starts below the strict set's last row, not at the relaxed set's top", async () => {
    const body: any = await (await get(`${QS}&page=2`)).json();
    // 5 strict rows left (indices 25-29), then the rung read anchored at the row it just served: the rows below it are
    // the continuation. Reading the relaxed set's top instead would hand back strict rows this walk already served.
    expect(ids(body)).toEqual([...STRICT_IDS.slice(25, 30), ...RUNG_ROWS.slice(0, 20).map((r) => r.id)]);
    expect(body.relaxed?.rungs).toEqual(["category"]);
    expect(body.hasNextPage).toBe(true);
  });

  it("page three continues the rung where page two stopped, instead of serving page two's window again", async () => {
    const page2: any = await (await get(`${QS}&page=2`)).json();
    const page3: any = await (await get(`${QS}&page=3`)).json();
    // Page three begins 50 rows into a list whose strict set holds 30, so it starts 20 rows below the strict set's last
    // row and serves the 20 rows left there. Without the anchor and the offset it served the relaxed top, which is page
    // one's own rows.
    expect(ids(page3)).toEqual(RUNG_ROWS.slice(20, 40).map((r) => r.id));
    const overlap = ids(page3).filter((id: string) => ids(page2).includes(id) || STRICT_IDS.includes(id));
    expect(overlap).toEqual([]);
    expect(page3.relaxed?.rungs).toEqual(["category"]);
  });

  it("a page past the relaxed set ends, and says a page number cannot continue past it", async () => {
    const page4: any = await (await get(`${QS}&page=4`)).json();
    // Nothing is left to serve on this page. A rung is still planned below the one it could locate (clearing the
    // country returns rows again), so the page number cannot say where page 4 starts - and the page ends and says so
    // rather than handing back a window an earlier page already had. The empty body and hasNextPage false are the part
    // a reader feels; pagePastStrict is the name of the boundary.
    expect(ids(page4)).toEqual([]);
    expect(page4.hasNextPage).toBe(false);
    expect(page4.pagePastStrict).toBe(true);
  });

  it("a page-number walk across two rungs never repeats a row", async () => {
    // 30 strict rows, 40 on the category rung, 30 on the country rung, pageSize 25: page 3 cannot be filled from the
    // rung it can locate, and a single offset into that rung cannot say where page 4 starts. Before this was refused,
    // page 4 restarted the country rung at its own top and served rows page 3 had already given.
    state.tables.jobs = [...STRICT_ROWS, ...RUNG_ROWS, ...FOREIGN_ROWS];
    state.tables.jobs_public = state.tables.jobs;
    const pages: any[] = [];
    for (const n of [1, 2, 3, 4]) pages.push(await (await get(`${QS}&page=${n}`)).json());
    const seen = new Set<string>();
    for (const body of pages) {
      for (const id of ids(body)) {
        expect(seen.has(id), `row ${id} served twice`).toBe(false);
        seen.add(id);
      }
    }
    // And the walk says where it stopped instead of promising a page it cannot locate.
    const page3 = pages[2];
    expect(page3.hasNextPage).toBe(false);
    expect(page3.pagePastStrict).toBe(true);
  });

  it("a page-number page whose anchor failed serves nothing, and the newest-sort tail does not fill it", async () => {
    // The tail is the escape hatch: it reads newest-first from an anchor of its own, so on a page-number request whose
    // position could not be located it would serve rows from the top of the feed - the repeat this path exists to stop.
    state.countFails = true;
    const page3: any = await (await get(`${QS}&page=3&sortBy=newest`)).json();
    expect(ids(page3)).toEqual([]);
    expect(page3.pagePastStrict).toBe(true);
    expect(page3.hasNextPage).toBe(false);
    expect(page3.nextCursor ?? null).toBe(null);
  });

  it("when the strict set cannot be located, the page ends rather than repeating a window", async () => {
    state.countFails = true;
    const page3: any = await (await get(`${QS}&page=3`)).json();
    expect(ids(page3)).toEqual([]);
    expect(page3.hasNextPage).toBe(false);
    // Named: this is the end a page-number caller cannot get past, not the end of the list.
    expect(page3.pagePastStrict).toBe(true);
  });
});

// Row 279: page two holds the last 5 strict rows, and the rung read that fills it spends the budget.
describe("a page that the ladder budget cut short hands back a cursor", () => {
  afterEach(() => { delete process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS; });

  it.each([["the cursor walk", true], ["the page-number walk", false]])("%s goes on to every job, each one once", async (_name, byCursor) => {
    process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS = "2000";
    const served: string[] = [];
    let cursor: string | null = null;
    for (let page = 1; page <= 8; page++) {
      state.rungHangs = page === 2;
      const body: any = await (await get(`${QS}&page=${page}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).json();
      served.push(...ids(body));
      if (page === 2) expect([body.partialReason, ids(body).length, body.hasNextPage, Boolean(body.nextCursor)]).toEqual(["ladder", 5, true, true]);
      if (!body.hasNextPage) break;
      cursor = byCursor || page > 1 ? body.nextCursor : null;
    }
    expect(served).toHaveLength(70);
    expect(new Set(served).size).toBe(70);
  }, 20000);

  it("a search of two words keeps no cursor, because its query does not read one", async () => {
    process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS = "2000";
    state.rungHangs = true;
    const body: any = await (await get(`${QS}&page=2&q=backend%20engineer`)).json();
    expect([body.partialReason, ids(body).length, body.nextCursor]).toEqual(["ladder", 5, null]);
  }, 20000);
});
