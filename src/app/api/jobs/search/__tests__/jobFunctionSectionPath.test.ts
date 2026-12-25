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
  reads: [] as Array<{ table: string; cols: string; ins: Array<{ col: string; values: unknown[] }>; limit: number | null }>,
  /** Every relation function call. The direct path must issue none. */
  rpcCalls: [] as Array<{ name: string; args: any }>,
  /** When true the relation hangs, the way a 3.5s read behaves from inside the route's budget. */
  relationHangs: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const ins: Array<{ col: string; values: unknown[] }> = [];
    let limit: number | null = null;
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
      if (limit !== null) data = data.slice(0, limit);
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
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (ins.push({ col: c, values: v }), preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "gte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "not") return (c: string, op: string, v: string) => (preds.push((r) => !(op === "ilike" && String(r[c] ?? "").toLowerCase().includes(v.replace(/^%|%$/g, "").toLowerCase()))), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((limit = t - f + 1), b);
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
    // A relation read is chainable in supabase-js: the route calls .rpc(...).select(...).order(...).limit(...), so the
    // mock has to answer that shape rather than a bare promise. The function's own predicate is applied here, because
    // the parity cell compares the direct path against exactly the rule the server runs.
    rpc: (name: string, args: any) => {
      const runner = () => {
        if (name === "jobs_matching_job_function_filter") {
          state.rpcCalls.push({ name, args });
          if (state.relationHangs) return new Promise(() => {});
          const cats: string[] = args?.p_category ?? [];
          const secs: string[] = args?.p_section ?? [];
          const data = (state.tables.jobs || []).filter(
            (r) =>
              (!cats.length || cats.includes(r.job_function_category)) &&
              (!secs.length || secs.includes(r.job_function_section)),
          );
          return Promise.resolve({ data, error: null });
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
  state.rpcCalls = [];
  state.relationHangs = false;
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

  it("asks the table for the section with .in() and no more rows than the page needs", async () => {
    const res = await get("pageSize=25&page=1&jobFunctionSection=Clinical%20%26%20Regulatory");
    expect(res.status).toBe(200);
    const read = state.reads.find((r) => r.table === "jobs" && r.ins.some((i) => i.col === "job_function_section"));
    expect(read, "the section predicate has to be on the table read").toBeTruthy();
    expect(read!.ins.find((i) => i.col === "job_function_section")!.values).toEqual(["Clinical & Regulatory"]);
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
    const res = await get("pageSize=25&page=1&jobFunctionPill=Registered%20Nurse");
    expect(res.status).toBe(200);
    expect(state.rpcCalls.length).toBe(1);
    expect(state.rpcCalls[0].args).toMatchObject({ p_pill: ["Registered Nurse"] });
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
