// A job-function name answers the same in any case.
//
// Measured live on careermonke.com, 25 Dec 2026, signed out: /api/jobs/search?jobFunctionCategory=Healthcare answered
// 200 with 19,443 bytes of jobs, while the same request with `healthcare` or `HEALTHCARE` answered 200 with
// {"jobs":[],"totalCount":null} and nothing on the page to say why. The filter columns hold the taxonomy's own
// spelling and the comparison against them is exact, so the case of a URL parameter - typed by a person, or copied out
// of a chat - decided whether a 64,301-row category rendered its empty card.
//
// These cells are on the route, not on the parser, because the parser being right is not the property that matters: the
// route has to send the definition's spelling to the column. A test of jobFunctionFilterArgs alone stays green if the
// route stops reading its params through it, which is the wiring this pins.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalJobFunctionNames } from "@/lib/jobs/jobFunctionTaxonomy";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, any>,
  reads: [] as Array<{ table: string; cols: string; ins: Array<{ col: string; op: "eq" | "in"; values: unknown[] }>; limit: number | null }>,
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
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => ({ data: { user: state.users[t] ?? null }, error: null }) },
    from,
    rpc: (name: string, args: any) => {
      const runner = () => {
        if (name === "jobs_matching_job_function_filter") {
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

const NURSE = mk("00000000-0000-4000-8000-000000000201", {});
const NURSE2 = mk("00000000-0000-4000-8000-000000000202", { title: "Senior Nurse" });
const SALES = mk("00000000-0000-4000-8000-000000000203", {
  job_function_category: "Sales", job_function_section: "Inside Sales", category: "sales", title: "Account Executive",
});

let search: (r: Request) => Promise<Response>;
const get = (qs: string) =>
  search(new Request(`http://localhost/api/jobs/search?${qs}&eligibility=off`, { headers: { Authorization: "Bearer tok-in" } }));
const ids = (body: any) => (body.jobs || []).map((j: any) => String(j.id)).sort();

// The job_function rung is on now, so a pick that comes up short loosens and keeps showing jobs: the two matching rows
// first, then a row that does not match the pick, identified in the data rather than on the card. These cells used to
// assert "a pick serves exactly the matching rows", which was true before the rung existed.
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

describe("a job-function name answers the same in any case", () => {
  it("serves the category for the lowercase spelling of its name", async () => {
    // The live symptom: this request answered {"jobs":[]} for a category that has 64,301 rows.
    const res = await get("pageSize=25&page=1&jobFunctionCategory=healthcare");
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expectWidenedJobFunction(body);
  });

  it("serves it for the uppercase spelling too", async () => {
    const res = await get("pageSize=25&page=1&jobFunctionCategory=HEALTHCARE");
    expectWidenedJobFunction(await res.json());
  });

  it("sends the definition's spelling to the column, not the spelling that arrived", async () => {
    const res = await get("pageSize=25&page=1&jobFunctionCategory=healthcare");
    expect(res.status).toBe(200);
    const read = state.reads.find((r) => r.table === "jobs" && r.ins.some((i) => i.col === "job_function_category"));
    expect(read, "the category predicate has to be on the table read").toBeTruthy();
    expect(read!.ins.find((i) => i.col === "job_function_category")!.values).toEqual(["Healthcare"]);
  });

  it("does the same for a section name", async () => {
    const res = await get("pageSize=25&page=1&jobFunctionSection=clinical%20%26%20regulatory");
    expectWidenedJobFunction(await res.json());
    const read = state.reads.find((r) => r.table === "jobs" && r.ins.some((i) => i.col === "job_function_section"));
    expect(read!.ins.find((i) => i.col === "job_function_section")!.values).toEqual(["Clinical & Regulatory"]);
  });

  it("refuses a name the taxonomy does not know, and reads nothing to answer it", async () => {
    const res = await get("pageSize=25&page=1&jobFunctionCategory=Astrology");
    expect(res.status).toBe(400);
    // Row 463: the status alone would pass a route that refused every unknown category with one generic message, and
    // the status plus the code would pass a route that refused and then went on to read. Code, name, message and the
    // absence of a job read are what make this the same refusal the five cells below assert.
    const body: any = await res.json();
    expect(body).toMatchObject({
      code: "UNKNOWN_JOB_FUNCTION_CATEGORY",
      category: "Astrology",
      error: "Unknown job function category: Astrology",
    });
    expect(ids(body)).toEqual([]);
    expect(state.reads.filter((r) => r.table.startsWith("jobs")), "and no job read runs").toEqual([]);
  });
});

// Row 463: an unknown category answered 200 with an empty list, which reads as "no jobs match". The status and the named
// value are asserted, because an empty list and a refusal both carry zero rows.
describe("a category that the taxonomy does not have is refused by name", () => {
  it.each([
    ["on its own", "jobFunctionCategory=Engineering", "Engineering"],
    ["on a later page", "jobFunctionCategory=Engineering&page=2", "Engineering"],
    ["beside a real one", "jobFunctionCategory=Product,Engineering", "Engineering"],
    ["over the length cap", `jobFunctionCategory=${"x".repeat(121)}`, "x".repeat(121)],
    ["on an id lookup", `jobFunctionCategory=Engineering&id=${NURSE.id}`, "Engineering"],
  ])("%s", async (_, qs, named) => {
    const res = await get(qs);
    const body: any = await res.json();
    expect(res.status).toBe(400);
    expect(body).toMatchObject({ code: "UNKNOWN_JOB_FUNCTION_CATEGORY", category: named, error: `Unknown job function category: ${named}` });
    expect(state.reads.filter((r) => r.table.startsWith("jobs")), "and no job read runs").toEqual([]);
  });

  it("still answers the rows of a real category: Product, 20 rows", async () => {
    const products = Array.from({ length: 20 }, (_, i) =>
      mk(`00000000-0000-4000-8000-0000000003${String(i).padStart(2, "0")}`, {
        title: `Product Manager ${i}`, category: "product", job_function_category: "Product", job_function_section: "Product Management",
        company: `Co ${i}`, company_id: `co_p${i}`,
      })
    );
    state.tables.jobs = [NURSE, SALES, ...products];
    const res = await get("pageSize=20&jobFunctionCategory=Product");
    expect(res.status).toBe(200);
    expect(ids(await res.json())).toEqual(products.map((p) => p.id));
  });

  it("refuses none of the taxonomy's own categories", async () => {
    for (const name of canonicalJobFunctionNames().categories.values()) {
      expect((await get(`jobFunctionCategory=${encodeURIComponent(name)}`)).status, name).toBe(200);
    }
  });

  it("page 2 returns the second slice of the sorted category rows and shares no id with page 1", async () => {
    const products = Array.from({ length: 12 }, (_, i) =>
      mk(`00000000-0000-4000-8000-0000000004${String(i).padStart(2, "0")}`, {
        title: `Product Manager ${i}`, category: "product", job_function_category: "Product", job_function_section: "Product Management",
        company: `Co ${i}`, company_id: `co_p${i}`,
        posted_at: new Date(NOW - i * 60_000).toISOString(),
        created_at: new Date(NOW - i * 60_000).toISOString(),
      })
    );
    state.tables.jobs = products;
    state.tables.jobs_public = products;
    const exp = products.map((p) => p.id);
    const p1Ids = ((await (await get("pageSize=5&page=1&sortBy=newest&jobFunctionCategory=product")).json()).jobs || []).map((j: any) => String(j.id));
    const p2Ids = ((await (await get("pageSize=5&page=2&sortBy=newest&jobFunctionCategory=product")).json()).jobs || []).map((j: any) => String(j.id));
    expect(p1Ids).toEqual(exp.slice(0, 5));
    expect(p2Ids).toEqual(exp.slice(5, 10));
    expect(p2Ids.every((id: string) => !p1Ids.includes(id))).toBe(true);
  });
});

// Row 442, 28 Dec 2026, measured on the served build c1fc0226fc6d: `jobFunctionSection=design-ux` (a slug) and
// `jobFunctionSection=Design & UX` (the sheet's own name) each answered 200 with zero rows and
// `jobFunctionFilter: applied`, while the column's own name `UI/UX Design` answered 25 on the same query. Row 463 had
// already decided what an unknown job-function name gets - a refusal that names it - but only for the category level,
// so the other two levels went on answering a page that reads as "nothing matched" rather than "that is not a name".
// These cells pin the same rule at those levels. The catalog the picker reads (/api/jobs/job-functions) serves the
// column's names only, so nothing the panel sends is refused here; what arrives with a slug or a sheet name is a saved
// value, a shared link or a hand-built request.
describe("a section or a pill the taxonomy does not have is refused by name, like the category", () => {
  it.each([
    ["a slug", "jobFunctionSection=design-ux", "UNKNOWN_JOB_FUNCTION_SECTION", "section", "design-ux"],
    ["the sheet's own name", "jobFunctionSection=Design%20%26%20UX", "UNKNOWN_JOB_FUNCTION_SECTION", "section", "Design & UX"],
    [
      "the sheet's name on the clinical side",
      "jobFunctionSection=Clinical%20%26%20Practice%20Operations",
      "UNKNOWN_JOB_FUNCTION_SECTION",
      "section",
      "Clinical & Practice Operations",
    ],
    [
      "one unknown value beside a real one",
      "jobFunctionSection=Clinical%20%26%20Regulatory,Design%20%26%20UX",
      "UNKNOWN_JOB_FUNCTION_SECTION",
      "section",
      "Design & UX",
    ],
    ["a pill the taxonomy never had", "jobFunctionPill=Registered%20Nurse", "UNKNOWN_JOB_FUNCTION_PILL", "pill", "Registered Nurse"],
  ])("%s", async (_, qs, code, level, named) => {
    const res = await get(qs);
    const body: any = await res.json();
    expect(res.status).toBe(400);
    // Code, level and name: an empty 200 and a refusal both carry zero rows, so the status alone would pass a route
    // that refused with one generic message, and the code alone would pass one that named the wrong level.
    expect(body).toMatchObject({ code, level, name: named, error: `Unknown job function ${level}: ${named}` });
    expect(body.jobFunctionFilter, "the response must not claim the filter was applied").toBeUndefined();
    expect(ids(body)).toEqual([]);
    expect(state.reads.filter((r) => r.table.startsWith("jobs")), "and no job read runs").toEqual([]);
  });

  it("refuses none of the taxonomy's own sections", async () => {
    // The other half of the rule: a blanket refusal would pass every cell above. Every name the sheet can send is a
    // name the definition has, so every one of them has to answer a page.
    for (const name of canonicalJobFunctionNames().sections.values()) {
      expect((await get(`jobFunctionSection=${encodeURIComponent(name)}`)).status, name).toBe(200);
    }
  });

  it("keeps a pill whose own name carries a comma", async () => {
    // Twelve pill names carry a comma ("Machine Learning, Deep Learning"). A check that split on the comma before
    // asking the whole string would call this two unknown names and refuse a pick the picker can send.
    const res = await get("jobFunctionPill=Machine%20Learning%2C%20Deep%20Learning");
    expect(res.status, "a real pill name with a comma in it").toBe(200);
  });
});
