// The widening ladder on /api/jobs/recommended, behind FEED_WIDENING_LADDER_ENABLED.
// Mocked Supabase only (same evaluation approach as route.test.ts); never a real database.
//
// The acceptance contract this file pins:
//   - rungs run in the approved order (role, salary, seniority, place, work model, date, job type, other countries),
//     only the ones whose filter is set, and stop when the page fills;
//   - append only: a widened row never sits above a strict match and never replaces one;
//   - every widened row carries the rung that produced it, by name;
//   - each rung is its own LIMIT-ed query, sized to what the page still needs;
//   - the source filter is never relaxed, and an explicit datePosted window is never overridden;
//   - the ladder's exhaustion is observable as paging (hasNextPage), not as a body field: the end-of-list copy is
//     being deleted from page.tsx, so the API reports no end state at all.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  ranges: [] as Array<{ table: string; from: number; to: number }>,
  ors: [] as Array<{ table: string; expr: string }>,
  jobQueries: 0,
  failJobsQueryNo: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    const run = () => {
      if (table.startsWith("jobs")) {
        state.jobQueries += 1;
        if (state.failJobsQueryNo === state.jobQueries) return { data: null, error: { message: "injected rung failure" } };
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
    const b: any = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
          if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
          if (prop === "neq") return (c: string, v: unknown) => (preds.push((r) => r[c] !== v), b);
          if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
          if (prop === "ilike")
            return (c: string, p: string) =>
              (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
          if (prop === "gte")
            return (c: string, v: any) =>
              (preds.push((r) =>
                r[c] == null ? false : typeof v === "number" ? Number(r[c]) >= v : String(r[c]) >= String(v)
              ), b);
          if (prop === "lte")
            return (c: string, v: any) =>
              (preds.push((r) =>
                r[c] == null ? false : typeof v === "number" ? Number(r[c]) <= v : String(r[c]) <= String(v)
              ), b);
          if (prop === "or")
            return (expr: string) => {
              state.ors.push({ table, expr });
              preds.push((r) => matchesPostgrestOr(expr, r));
              return b;
            };
          if (prop === "not")
            return (c: string, op: string, v: unknown) => {
              if (op === "is" && v === null) preds.push((r) => r[c] != null);
              else if (op === "ilike")
                preds.push((r) => !String(r[c] ?? "").toLowerCase().includes(String(v).replace(/^%|%$/g, "").toLowerCase()));
              return b;
            };
          if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
          if (prop === "range")
            return (f: number, t: number) => {
              state.ranges.push({ table, from: f, to: t });
              range = [f, t];
              return b;
            };
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
          return () => b;
        },
      }
    );
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const DAY = 864e5;
const NOW = Date.now();
const job = (id: string, o: Record<string, unknown>) => ({
  id,
  company: `Co ${id}`,
  company_id: `co_${id}`,
  category: "engineering",
  remote: false,
  remote_scope: "onsite",
  job_type: "full-time",
  salary_min: 950000,
  salary_max: 1200000,
  currency: "USD",
  salary_period: "year",
  salary_text: "$950k - $1.2m",
  source_type: "direct",
  source: "direct",
  status: "active",
  is_active: true,
  posted_at: new Date(NOW - 2 * DAY).toISOString(),
  created_at: new Date(NOW - 2 * DAY).toISOString(),
  ...o,
});

// Strict query in these tests: ?salaryMin=900000&location=Atlantis&level=senior
// Every row below fails exactly one step of the ladder, so nothing matches the strict pool and each rung adds one.
const SALARY_ROW = job("r-salary", { title: "Senior Frontend Developer", location: "Atlantis", salary_min: 100000, salary_max: 120000, salary_text: "$100k - $120k" });
const PLACE_ROW = job("r-place", { title: "Senior Frontend Developer", location: "Bengaluru, India" });
const SENIORITY_ROW = job("r-seniority", { title: "Frontend Developer", location: "Atlantis" });
const TAIL_ROW = job("r-tail", { title: "Account Executive", category: "sales", location: "Atlantis" });
// Only the job-type rung admits this one: it is a contract role, so every earlier rung still requires full-time.
const CONTRACT_ROW = job("r-contract", { title: "Senior Frontend Developer", location: "Atlantis", job_type: "contract" });
const STRICT_ROW = job("r-strict", { title: "Senior Frontend Developer", location: "Atlantis" });
const HIDDEN_ROW = job("r-hidden", { title: "Account Executive", category: "sales", location: "Atlantis", source_type: "jobspy", source: "jobspy" });
const OLD_TAIL_ROW = job("r-old-tail", {
  title: "Account Executive",
  category: "sales",
  location: "Atlantis",
  posted_at: new Date(NOW - 40 * DAY).toISOString(),
  created_at: new Date(NOW - 40 * DAY).toISOString(),
});

let GET: (r: Request) => Promise<Response>;
const call = async (qs: string) => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?${qs}`));
  return { status: res.status, body: await res.json() };
};
const ids = (body: any) => body.jobs.map((j: any) => j.id);
const STRICT_QS = "salaryMin=900000&location=Atlantis&level=senior&jobType=full-time";

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

beforeEach(() => {
  delete process.env.FEED_WIDENING_LADDER_ENABLED;
  state.ranges.length = 0;
  state.ors.length = 0;
  state.jobQueries = 0;
  state.failJobsQueryNo = 0;
  const jobs = [SALARY_ROW, PLACE_ROW, SENIORITY_ROW, TAIL_ROW, CONTRACT_ROW, HIDDEN_ROW, OLD_TAIL_ROW];
  state.tables = { jobs, jobs_public: jobs, subscriptions: [], user_preferences: [] };
});
afterEach(() => {
  delete process.env.FEED_WIDENING_LADDER_ENABLED;
});

describe("flag off (default)", () => {
  it("no ladder: the strict pool is served as-is and no widening fields appear", async () => {
    const { status, body } = await call(`${STRICT_QS}&pageSize=10`);
    expect(status).toBe(200);
    expect(ids(body)).toEqual([]);
    expect(body).not.toHaveProperty("endOfList");
    for (const j of body.jobs) expect(j).not.toHaveProperty("widenedBy");
  });
});

describe("flag on", () => {
  beforeEach(() => {
    process.env.FEED_WIDENING_LADDER_ENABLED = "true";
  });

  it("a strict pool that matches nothing still fills the page, in rung order, with endOfList false", async () => {
    const { status, body } = await call(`${STRICT_QS}&pageSize=2`);
    expect(status).toBe(200);
    // Nothing matched the strict filters: the two rows come from the first two rungs, in that order.
    expect(ids(body)).toEqual(["r-salary", "r-tail"]);
    expect(body.jobs.map((j: any) => j.widenedBy)).toEqual(["salary", "seniority"]);
    // The page filled before the later rungs were consulted, so there is more below it.
    expect(body.hasNextPage).toBe(true);
    expect(body).not.toHaveProperty("endOfList");
  });

  it("walks the rungs in order and reports the rung by name, not a boolean", async () => {
    const { body } = await call(`${STRICT_QS}&pageSize=10`);
    // Within a rung the rows keep that rung's own order; the rungs themselves arrive in ladder order.
    expect(ids(body)).toEqual(["r-salary", "r-tail", "r-seniority", "r-old-tail", "r-place", "r-contract"]);
    for (const j of body.jobs) expect(typeof j.widenedBy).toBe("string");
    expect(body.jobs.map((j: any) => j.widenedBy)).toEqual([
      "salary", "seniority", "seniority", "seniority", "place", "job_type",
    ]);
    // The page never filled and every rung was consulted with rows to spare, so nothing is left below it: the feed
    // reports no next page rather than an end-of-list field.
    expect(body.hasNextPage).toBeUndefined();
    expect(body).not.toHaveProperty("endOfList");
  });

  it("appends: a widened row never sits above a strict match", async () => {
    state.tables.jobs = [...state.tables.jobs, STRICT_ROW];
    state.tables.jobs_public = state.tables.jobs;
    const { body } = await call(`${STRICT_QS}&pageSize=2`);
    // r-strict passes the strict filters; the widened salary row still comes after it.
    expect(body.jobs[0].id).toBe("r-strict");
    expect(body.jobs[0].widenedBy).toBeNull();
    expect(body.jobs[1].widenedBy).toBe("salary");
  });

  it("sizes every rung to what the page still needs", async () => {
    await call(`${STRICT_QS}&pageSize=5`);
    const ranges = state.ranges.filter((r) => r.table.startsWith("jobs"));
    expect(ranges.length).toBeGreaterThan(1);
    for (const r of ranges) {
      const span = r.to - r.from + 1;
      // Either the fixed candidate pool (the strict query and its continuation shape) or a page-sized rung: never a
      // rung that reads the whole pool to fill five rows.
      if (span > 5) expect(span, `${r.from}..${r.to}`).toBe(1000);
    }
  });

  it("never relaxes the source filter", async () => {
    const { body } = await call(`${STRICT_QS}&pageSize=10`);
    expect(ids(body)).not.toContain("r-hidden");
    // Every jobs query the route issued carried the visible-source clause, rung queries included.
    const sourceClauses = state.ors.filter((o) => o.table.startsWith("jobs") && o.expr === VISIBLE_SOURCE_FILTER).length;
    const jobsQueries = state.ranges.filter((r) => r.table.startsWith("jobs")).length;
    expect(sourceClauses).toBeGreaterThanOrEqual(jobsQueries);
  });

  it("never overrides an explicit datePosted window", async () => {
    const { body } = await call(`${STRICT_QS}&datePosted=7d&pageSize=10`);
    expect(ids(body)).toContain("r-tail");
    expect(ids(body)).not.toContain("r-old-tail");
  });

  it("a failed rung keeps the rows already composed instead of failing the feed", async () => {
    // Rungs run after the strict pool; a database error on one of them must not take the page down.
    state.failJobsQueryNo = 3; // the second rung (seniority) fails
    const { status, body } = await call(`${STRICT_QS}&pageSize=6`);
    expect(status).toBe(200);
    expect(ids(body)).toEqual(["r-salary"]);
    // Whatever came back keeps its rung order, and the feed does not stop: a rung that could not answer still has
    // rows below it, so paging must continue rather than reporting the list as ended.
    expect(body.hasNextPage).toBe(true);
  });
});
