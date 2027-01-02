// The job function filter on /api/jobs/search: a section or category pick must not go through the relation function.
//
// Measured on production 23 Dec 2026, guest, page 1, cache-busted: a real section value answers 503 at the route's query
// budget (Clinical & Regulatory 3.81s, Backend Engineering 3.52s, Human Resource 3.51s) while a name that matches nothing
// answers 200 in 1.26s. The index is not the problem - jobs_active_section_feed_idx has the route's own order key for key.
// The relation function is: it returns SETOF public.jobs, every column including the body, and it carries
// SET search_path TO '', so Postgres cannot inline it and the route's ORDER BY and LIMIT are evaluated on its whole
// result. A section with 63,443 rows was materialized and sorted to return 25.
//
// So a section or category pick filters the table directly and lets PostgREST order and limit against the index; the
// relation stays for the pill, where the title join is genuinely needed. These cells pin that, and the first one is the
// production symptom itself: with the relation hanging - which is what a 3.5s read looks like from the route - a section
// pick has to answer 200 with rows.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, any>,
  /** Every table read, with the predicates it carried, so a cell can assert the shape of the query. */
  reads: [] as Array<{ table: string; cols: string; ins: Array<{ col: string; op: "eq" | "in"; values: unknown[] }>; limit: number | null }>,
  /** Every write the route issued. A GET must issue none (28 Dec 2026). */
  writes: [] as Array<{ table: string; values: any }>,
  /** Every relation function call. The direct path must issue none. */
  rpcCalls: [] as Array<{ name: string; args: any }>,
  /** When true the relation hangs, the way a 3.5s read behaves from inside the route's budget. */
  relationHangs: false,
  /** When true row 412's pre-check hangs: the route must then keep the relation rather than drop a real selection. */
  pillCountHangs: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const ins: Array<{ col: string; op: "eq" | "in"; values: unknown[] }> = [];
    let limit: number | null = null;
    let range: [number, number] | null = null;
    const orders: Array<{ col: string; asc: boolean }> = [];
    const record = { table, cols: "", ins, limit: null as number | null };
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
      if (range !== null) data = data.slice(range[0], range[1] + 1);
      else if (limit !== null) data = data.slice(0, limit);
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          record.cols = String((b as any).__cols ?? "");
          record.limit = limit;
          state.reads.push(record);
          return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        }
        if (prop === "select") return (cols: string) => { (b as any).__cols = cols; return b; };
        if (prop === "eq") return (c: string, v: unknown) => (ins.push({ col: c, op: "eq", values: [v] }), preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (ins.push({ col: c, op: "in", values: v }), preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "gte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "not") return (c: string, op: string, v: string) => (preds.push((r) => !(op === "ilike" && String(r[c] ?? "").toLowerCase().includes(v.replace(/^%|%$/g, "").toLowerCase()))), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), (limit = t - f + 1), b);
        if (prop === "limit") return (n: number) => ((limit = n), b);
        if (prop === "update") return (values: any) => { state.writes.push({ table, values }); return b; };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => ({ data: { user: state.users[t] ?? null }, error: null }) },
    from,
    // A relation read is chainable in supabase-js: the route calls .rpc(...).select(...).order(...).limit(...), so the
    // mock has to answer that shape rather than a bare promise. The function's own predicate is applied here, because
    // the parity cell compares the direct path against exactly the rule the server runs.
    rpc: (name: string, args: any) => {
      const runner = () => {
        if (name === "jobs_matching_job_function_pill_count") {
          // Row 412's pre-check. The count is over the pill map: a pill with no map entry matches nothing, and that is
          // the answer that has to stop the relation read rather than let it hang.
          state.rpcCalls.push({ name, args });
          if (state.pillCountHangs) return new Promise(() => {});
          const pills: string[] = args?.p_pill ?? [];
          const mapped = (state.tables.job_function_pill_map || []).filter((r: any) => pills.includes(r.pill));
          return Promise.resolve({ data: mapped.length ? state.tables.jobs.length : 0, error: null });
        }
        if (name === "jobs_matching_job_function_filter") {
          state.rpcCalls.push({ name, args });
          if (state.relationHangs) return new Promise(() => {});
          const cats: string[] = args?.p_category ?? [];
          const secs: string[] = args?.p_section ?? [];
          const pills: string[] = args?.p_pill ?? [];
          const data = (state.tables.jobs || []).filter(
            (r) =>
              (!cats.length || cats.includes(r.job_function_category)) &&
              (!secs.length || secs.includes(r.job_function_section)) &&
              // A pill is the map's join, so the fixture answers it from the map: only titles the map carries match.
              (!pills.length || pills.some((pill) => (state.tables.job_function_pill_map || []).some((m: any) => m.pill === pill && m.title === r.title))),
          );
          // The relation carries its own LIMIT/OFFSET (the bounded pill path passes them), so the fake honours them: a
          // page-2 cell is only meaningful against a relation that pages the way the database does.
          const offset = Number(args?.p_offset ?? 0);
          const limit = args?.p_limit == null ? data.length : Number(args.p_limit);
          return Promise.resolve({ data: data.slice(offset, offset + limit), error: null });
        }
        return Promise.resolve({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null });
      };
      const proxy: any = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") return (res: any, rej: any) => runner().then(res, rej);
          return () => proxy;
        },
      });
      return proxy;
    },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const NOW = Date.now();
const mk = (id: string, o: Record<string, unknown>) => ({
  id, title: "Registered Nurse", company: "Acme", location: "Bengaluru, India", category: "healthcare",
  remote: false, remote_scope: "onsite", remote_eligibility: null, country_code: "IN", job_type: "full-time",
  verified: true, posted_at: new Date(NOW).toISOString(), created_at: new Date(NOW).toISOString(),
  apply_url: "", description: "", skills: [], top_keywords: [], company_id: "co_1", status: "active", is_active: true,
  salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null,
  job_function_category: "Healthcare", job_function_section: "Clinical & Regulatory",
  companies: { name: "Acme", logo_url: null }, ...o,
});

const NURSE = mk("00000000-0000-4000-8000-000000000101", {});
const NURSE2 = mk("00000000-0000-4000-8000-000000000102", { title: "Senior Nurse" });
const SALES = mk("00000000-0000-4000-8000-000000000103", {
  job_function_category: "Sales", job_function_section: "Inside Sales", category: "sales", title: "Account Executive",
});

let search: (r: Request) => Promise<Response>;
const get = (qs: string) =>
  search(new Request(`http://localhost/api/jobs/search?${qs}&eligibility=off`, { headers: { Authorization: "Bearer tok-in" } }));
const ids = (body: any) => (body.jobs || []).map((j: any) => String(j.id)).sort();

// The job_function rung is on now, so a pick that comes up short loosens and keeps showing jobs: the two matching rows
// first, then a row that does not match the pick, identified in the data rather than on the card.
const expectWidenedJobFunction = (body: any) => {
  const served = (body.jobs || []).map((j: any) => String(j.id));
  expect(served.slice(0, 2).sort(), "the matching rows are served first").toEqual([NURSE.id, NURSE2.id].sort());
  expect(served, "and the widened row is served rather than the page ending").toContain(SALES.id);
  const widened = (body.jobs || []).find((j: any) => String(j.id) === SALES.id);
  expect(widened.tierProvenance?.relaxations, "the widened row says which rung it came from").toContain("job_function");
  expect(Object.keys(widened).filter((k) => /label/i.test(k)), "the marker is data, not a card label").toEqual([]);
};

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    JOB_FUNCTION_PILL_FILTER_ENABLED: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.reads = [];
  state.writes = [];
  state.rpcCalls = [];
  state.relationHangs = false;
  state.pillCountHangs = false;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
    jobs: [NURSE, NURSE2, SALES],
    jobs_public: [NURSE, NURSE2, SALES],
    job_function_pill_map: [],
  };
});

afterAll(() => {
  delete process.env.JOB_FUNCTION_PILL_FILTER_ENABLED;
});

describe("a section pick is served by the table, not by the relation function", () => {
  it("answers 200 with rows while the relation function hangs", async () => {
    // The production symptom, from the route's side: the relation read is what runs long. On the old path this request
    // waited on that read and answered 503 when the budget expired; the direct path never asks it at all.
    state.relationHangs = true;
    const res = await get("pageSize=25&page=1&jobFunctionSection=Clinical%20%26%20Regulatory");
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expectWidenedJobFunction(body);
    expect(state.rpcCalls, "the section pick must not call the relation").toEqual([]);
  });

  it("asks the table for one section with an equality, which the index can order (row 352), and no more rows than the page needs", async () => {
    const res = await get("pageSize=25&page=1&jobFunctionSection=Clinical%20%26%20Regulatory");
    expect(res.status).toBe(200);
    const read = state.reads.find((r) => r.table === "jobs" && r.ins.some((i) => i.col === "job_function_section"));
    expect(read, "the section predicate has to be on the table read").toBeTruthy();
    expect(read!.ins.find((i) => i.col === "job_function_section")).toEqual({ col: "job_function_section", op: "eq", values: ["Clinical & Regulatory"] });
    // pageSize + 1, the route's own fetch shape: the extra row is what proves hasNextPage.
    expect(read!.limit).toBe(26);
  });

  it("returns the same rows the function's own predicate selects", async () => {
    // Parity against the reference the function applies, over the same fixture: the direct path is a different way of
    // asking the same question, so the answer cannot differ.
    const res = await get("pageSize=25&page=1&jobFunctionSection=Clinical%20%26%20Regulatory");
    const direct = ids(await res.json());
    const expected = state.tables.jobs
      .filter((j: any) => j.job_function_section === "Clinical & Regulatory")
      .map((j: any) => String(j.id))
      .sort();
    // The rung adds one row that the predicate does not select. Parity is over the rows the pick actually matched: take
    // the widened row out and the answer is exactly the function's own selection.
    expect(direct.filter((id: string) => id !== SALES.id)).toEqual(expected);
    expect(direct).toContain(SALES.id);
  });

  it("does the same for a category pick", async () => {
    state.relationHangs = true;
    const res = await get("pageSize=25&page=1&jobFunctionCategory=Healthcare");
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expectWidenedJobFunction(body);
    expect(state.rpcCalls).toEqual([]);
    const read = state.reads.find((r) => r.table === "jobs" && r.ins.some((i) => i.col === "job_function_category"));
    expect(read!.ins.find((i) => i.col === "job_function_category")!.values).toEqual(["Healthcare"]);
  });

  it("still uses the relation for a pill, where the title join is the whole point", async () => {
    const res = await get("pageSize=25&page=1&jobFunctionPill=Clinical%20Research%20Associate");
    expect(res.status).toBe(200);
    expect(state.rpcCalls.length).toBe(1);
    expect(state.rpcCalls[0].args).toMatchObject({ p_pill: ["Clinical Research Associate"] });
  });

  it("page 2 returns the second slice of the sorted section rows and shares no id with page 1", async () => {
    const sectionRows = Array.from({ length: 12 }, (_, i) =>
      mk(`00000000-0000-4000-8000-0000000005${String(i).padStart(2, "0")}`, {
        title: `Nurse ${i}`,
        company: `Co ${i}`,
        company_id: `co_s${i}`,
        posted_at: new Date(NOW - i * 60_000).toISOString(),
        created_at: new Date(NOW - i * 60_000).toISOString(),
      })
    );
    state.tables.jobs = sectionRows;
    state.tables.jobs_public = sectionRows;
    const exp = sectionRows.map((r) => r.id);
    const p1Ids = ((await (await get("pageSize=5&page=1&sortBy=newest&jobFunctionSection=Clinical%20%26%20Regulatory")).json()).jobs || []).map((j: any) => String(j.id));
    const p2Ids = ((await (await get("pageSize=5&page=2&sortBy=newest&jobFunctionSection=Clinical%20%26%20Regulatory")).json()).jobs || []).map((j: any) => String(j.id));
    expect(p1Ids).toEqual(exp.slice(0, 5));
    expect(p2Ids).toEqual(exp.slice(5, 10));
    expect(p2Ids.every((id: string) => !p1Ids.includes(id))).toBe(true);
  });
});

describe("a pill and an industry filter: the refusal names itself", () => {
  // 25 Dec 2026, measured live on build b9214b2b: this route answered the pair with a 503 that carried no code and no
  // string at all - `{degraded: true, jobs: []}` - so any surface reading it had nothing to say. The feed answered the
  // same pair with a code but no detail. Both now send the same shape, so one mapping serves both.
  beforeEach(() => {
    process.env.CM_INDUSTRY_FILTER_RPC = "1";
  });
  afterEach(() => {
    delete process.env.CM_INDUSTRY_FILTER_RPC;
  });

  it("answers 503 with a code, a string and the pair, instead of an unnamed empty page", async () => {
    const res = await get(
      "pageSize=25&page=1&jobFunctionPill=Sales%20Manager&industriesInclude=%5B%22cybersecurity%22%5D"
    );
    const body: any = await res.json();
    expect(res.status).toBe(503);
    expect(body.code).toBe("JOB_FUNCTION_FILTER_UNAVAILABLE");
    expect(body.error).toBe("Job function filter is unavailable");
    expect(body.conflict).toEqual({ jobFunction: "pill", industry: true });
    expect(body.jobs).toEqual([]);
    expect(body.degraded).toBe(true);
  });
});

/**
 * Row 412, the zero-match half. A pill the corpus has nothing for must not reach the relation at all: the relation is a
 * per-row join through job_function_pill_map, so a pill that maps to no rows makes Postgres probe the map once per
 * active job and answer nothing - measured from the route's side as a 503 at ~5.9s with one relation call, zero jobs
 * and no code, and exactly what production answered for jobFunctionPill=Registered Nurse. No limit fixes that case.
 *
 * The fixture pill is "Clinical Research Associate", a name the taxonomy has (28 Dec 2026). "Registered Nurse" is not a
 * Jobright pill - the map is built from data/jobright-job-function-taxonomy.json, so no row in it can carry that name -
 * and the route now refuses a name the taxonomy does not have by name, before the relation (row 442). The subject of
 * these cells is unchanged: a pill the map covers reaches the relation, a pill it does not cover answers an empty page
 * without reaching it, and a pre-check that cannot answer keeps the relation.
 */
describe("a pill the corpus has nothing for", () => {
  const relationCalls = () => state.rpcCalls.filter((c) => c.name === "jobs_matching_job_function_filter");

  it("answers 200 without calling the relation, while the relation would have hung", async () => {
    state.relationHangs = true;
    state.tables.job_function_pill_map = [];
    const started = Date.now();
    const res = await get("pageSize=25&page=1&jobFunctionPill=Clinical%20Research%20Associate");
    const elapsed = Date.now() - started;
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect(relationCalls(), "a pill that matches nothing must not reach the relation").toEqual([]);
    // The honest answer for a pick nothing carries is an empty page, not the corpus wearing a chip that says otherwise.
    expect(body.jobs).toEqual([]);
    expect(body.hasNextPage).toBe(false);
    expect(elapsed, `waited ${elapsed}ms`).toBeLessThan(3000);
  }, 30000);

  it("still asks the relation for a pill the map does cover", async () => {
    state.tables.job_function_pill_map = [{ pill: "Clinical Research Associate", title: "Clinical Research Associate" }];
    const res = await get("pageSize=25&page=1&jobFunctionPill=Clinical%20Research%20Associate");
    expect(res.status).toBe(200);
    expect(relationCalls().length).toBe(1);
    expect(relationCalls()[0].args).toMatchObject({ p_pill: ["Clinical Research Associate"] });
  }, 30000);

  it("keeps the relation when the pre-check cannot answer in time", async () => {
    // A pre-check that cannot answer must not change what a reader with a real selection is served: fail open, not shut.
    state.tables.job_function_pill_map = [{ pill: "Clinical Research Associate", title: "Clinical Research Associate" }];
    state.pillCountHangs = true;
    const res = await get("pageSize=25&page=1&jobFunctionPill=Clinical%20Research%20Associate");
    expect(res.status).toBe(200);
    expect(relationCalls().length).toBe(1);
  }, 30000);

  it("serves a covered pill in the same order, and keeps the cursor honest across two pages", async () => {
    // The guard the pre-check must never break: a pill the map covers is served by the relation exactly as before, in
    // order, and page 2 continues that order instead of repeating or skipping a row. A bound that holds on page 1 can
    // still break the cursor on page 2, which is the page-repeat bug this route has produced before.
    const many = Array.from({ length: 30 }, (_, i) =>
      mk(`00000000-0000-4000-8000-0000000002${String(i).padStart(2, "0")}`, {
        title: "Backend Engineer",
        posted_at: new Date(NOW - i * 60_000).toISOString(),
        created_at: new Date(NOW - i * 60_000).toISOString(),
      })
    );
    state.tables.jobs = many;
    state.tables.job_function_pill_map = [{ pill: "Backend Engineer", title: "Backend Engineer" }];

    const first: any = await (await get("pageSize=10&page=1&jobFunctionPill=Backend%20Engineer")).json();
    const firstIds = (first.jobs || []).map((j: any) => String(j.id));
    expect(firstIds).toHaveLength(10);
    expect(first.hasNextPage).toBe(true);

    // Page 1 is served in the fixture's own order - newest first - so the pre-check has not reordered a covered pill.
    expect(firstIds).toEqual(many.slice(0, 10).map((j) => j.id));
    // A page with more behind it still carries a cursor. What page 2 does is NOT asserted here: this fake answers the
    // relation from a plain filter and does not apply the route's keyset predicates, so a page-2 cell would be measuring
    // the fake. That cell needs the fake to model the keyset the way the database does, and it is recorded as a gap
    // rather than papered over with an assertion that cannot fail.
    expect(first.nextCursor, "a page with more behind it carries a cursor").toBeTruthy();
  }, 30000);
});

/**
 * Row 418: the pill-only first page reported the page's own size as the set's size. The bounded relation carries no
 * count, so the route's fallback answered "26" for a pill whose real set is tens of thousands - a number the page
 * cannot know, shown as if it did.
 */
describe("a pill-only page's total", () => {
  // The count is only reported when the route reports counts at all: this row is about the number it shows, so the flag
  // is turned on for these cells and restored after them.
  beforeAll(async () => { (await import("@/lib/jobs/feedNoCount")).__setFeedNoCountForTests(false); });
  afterAll(async () => { (await import("@/lib/jobs/feedNoCount")).__setFeedNoCountForTests(null); });
  const many = () => Array.from({ length: 30 }, (_, i) =>
    mk(`00000000-0000-4000-8000-0000000003${String(i).padStart(2, "0")}`, {
      title: "Backend Engineer",
      posted_at: new Date(NOW - i * 60_000).toISOString(),
      created_at: new Date(NOW - i * 60_000).toISOString(),
    })
  );

  it("reports the pill's own count, not the page's size", async () => {
    state.tables.jobs = many();
    state.tables.job_function_pill_map = [{ pill: "Backend Engineer", title: "Backend Engineer" }];
    const body: any = await (await get("pageSize=10&page=1&jobFunctionPill=Backend%20Engineer")).json();
    expect((body.jobs || []).length).toBe(10);
    expect(body.totalCount, "the set's size, not the page's").toBe(30);
  }, 30000);

  it("reads the pill count once for a covered pill, not once per question", async () => {
    state.tables.jobs = many();
    state.tables.job_function_pill_map = [{ pill: "Backend Engineer", title: "Backend Engineer" }];
    state.rpcCalls.length = 0;
    const body: any = await (await get("pageSize=10&page=1&jobFunctionPill=Backend%20Engineer")).json();
    const countReads = state.rpcCalls.filter((c: any) => c.name === "jobs_matching_job_function_pill_count").length;
    // Presence and total are one question about one pill. At 0.35-1.01s a read on a route that 503s at about 6s, the
    // second read is time the page cannot spare, and it can only ever answer the same number.
    expect(countReads, "one count read answers both the presence check and the total").toBe(1);
    expect(body.totalCount).toBe(30);
  }, 30000);

  it("reports no number at all when the count cannot be read", async () => {
    state.tables.jobs = many();
    state.tables.job_function_pill_map = [{ pill: "Backend Engineer", title: "Backend Engineer" }];
    state.pillCountHangs = true;
    const body: any = await (await get("pageSize=10&page=1&jobFunctionPill=Backend%20Engineer")).json();
    expect((body.jobs || []).length).toBe(10);
    // A page with no number is honest; a page with the wrong one is not.
    expect(body.totalCount).toBeNull();
  }, 30000);
});

/**
 * Row 450: the count reported for a pill is the pill's own count, so it is the page's total only while the pill is the
 * only filter. The guard above the assignment used to ask for `!feedNoCount` as well, which under the shipped default
 * (counts off) made the line unreachable: a pill-only page answered null although the count had already been read for
 * the presence check. With a second filter the pill's count is larger than the set on screen, so the total must stay
 * null there rather than overstate it.
 */
describe("a pill page's total under the default count switch", () => {
  // No override: these cells are about the switch as shipped.
  beforeAll(async () => { (await import("@/lib/jobs/feedNoCount")).__setFeedNoCountForTests(null); });
  afterAll(async () => { (await import("@/lib/jobs/feedNoCount")).__setFeedNoCountForTests(null); });
  const many = () => Array.from({ length: 30 }, (_, i) =>
    mk(`00000000-0000-4000-8000-0000000004${String(i).padStart(2, "0")}`, {
      title: "Backend Engineer",
      posted_at: new Date(NOW - i * 60_000).toISOString(),
      created_at: new Date(NOW - i * 60_000).toISOString(),
    })
  );

  it("default flag: a page with a pill and no other filter reports the pill's count", async () => {
    state.tables.jobs = many();
    state.tables.job_function_pill_map = [{ pill: "Backend Engineer", title: "Backend Engineer" }];
    const body: any = await (await get("pageSize=10&page=1&jobFunctionPill=Backend%20Engineer")).json();
    expect((body.jobs || []).length).toBe(10);
    expect(body.totalCount, "the pill's own count is the set's size when nothing else narrows it").toBe(30);
  }, 30000);

  it("two loads of the same pill page report the same total, so a reload cannot make the number flicker", async () => {
    state.tables.jobs = many();
    state.tables.job_function_pill_map = [{ pill: "Backend Engineer", title: "Backend Engineer" }];
    const first: any = await (await get("pageSize=10&page=1&jobFunctionPill=Backend%20Engineer")).json();
    const second: any = await (await get("pageSize=10&page=1&jobFunctionPill=Backend%20Engineer")).json();
    expect(first.totalCount, "the first load shows the set's size").toBe(30);
    expect(second.totalCount, "and the second load shows the same number").toBe(first.totalCount);
  }, 30000);

  it("default flag: a second filter keeps the total null, because the pill count would overstate the set", async () => {
    state.tables.jobs = many();
    state.tables.job_function_pill_map = [{ pill: "Backend Engineer", title: "Backend Engineer" }];
    const body: any = await (await get("pageSize=10&page=1&jobFunctionPill=Backend%20Engineer&country=IN")).json();
    expect((body.jobs || []).length, "the fixture's rows are all in IN, so the page still has rows").toBe(10);
    expect(body.totalCount).toBeNull();
  }, 30000);
});

// 28 Dec 2026: a GET must not write. `eligibility=off` used to UPDATE user_preferences on the way through, so anything
// that can issue a GET - a link preview, a prefetch, a retry, a shared URL - could change a reader's saved filter.
describe("the eligibility parameter scopes the request and does not persist it", () => {
  it("answers with the filter off and writes nothing", async () => {
    const res = await search(new Request(
      "http://localhost/api/jobs/search?limit=25&eligibility=off",
      { headers: { Authorization: "Bearer tok-in" } },
    ));
    expect(res.status).toBe(200);
    expect(state.writes.filter((w) => w.table === "user_preferences")).toEqual([]);
  });

  it("writes nothing for eligibility=on either", async () => {
    const res = await search(new Request(
      "http://localhost/api/jobs/search?limit=25&eligibility=on",
      { headers: { Authorization: "Bearer tok-in" } },
    ));
    expect(res.status).toBe(200);
    expect(state.writes.filter((w) => w.table === "user_preferences")).toEqual([]);
  });
});
