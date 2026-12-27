// An empty page must name why.
//
// The live shape (27 Dec 2026, probe on build c53e1b142180): one URL answered twice, forty seconds apart. The first
// answer was 200 with 0 rows, `x-cm-relaxed: none` and no degraded marker; the second was 200 with 25 rows and
// `x-cm-relaxed: place`. Same reader, same filters, same corpus - only the widening read's luck differed. So a reader
// can be told "nothing matches" while the ladder can demonstrably reach 25 rows, and nothing on the page says a read
// was the thing that gave way.
//
// Two ways a page composes to zero rows with no marker, and the rule for each (main, 27 Dec: "a page that serves zero
// rows must either name why, or widen and name what it widened"):
//   - a widening read did not answer -> we do not know whether there is anything, so the answer is a retry, not an
//     empty list (the 21 Dec rule: rows or a retry, never a blank page);
//   - every rung answered and every rung was dry -> the empty page is true, and it says the ladder was walked to the
//     end, so it cannot be mistaken for the first case.
//
// Mocked Supabase only (same evaluation approach as ladderWalk.test.ts); never a real database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr, evalPostgrestNode } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { isCompanyMarkRead as isCompanyMark } from "./jobsReadLabel";

afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  /** Fault injection: a widening read answers an error, the way a timed-out or refused rung query does live. */
  failRungReads: false,
  rungReads: 0,
  strictReads: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let isCompanyMarkRead = false;
    // Does this read carry the reader's place filter? The strict read does; every rung that relaxes the place does
    // not, which is what makes "the widening reads" addressable without knowing the query's internals.
    let hasPlaceFilter = false;
    const run = () => {
      const isPool = table.startsWith("jobs") && !isCompanyMarkRead;
      if (isPool) {
        if (hasPlaceFilter) state.strictReads += 1;
        else {
          state.rungReads += 1;
          if (state.failRungReads) return { data: null, error: { message: "injected: widening read did not answer" } };
        }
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
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => ((isCompanyMarkRead = isCompanyMarkRead || isCompanyMark(cols)), b);
        if (prop === "eq") return (c: string, v: unknown) => {
          if (c === "location") hasPlaceFilter = true;
          preds.push((r) => r[c] === v);
          return b;
        };
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => {
          if (c === "location") hasPlaceFilter = true;
          preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase()));
          return b;
        };
        if (prop === "or") return (expr: string) => {
          if (/location/i.test(expr)) hasPlaceFilter = true;
          preds.push((r) => matchesPostgrestOr(expr, r));
          return b;
        };
        if (prop === "not") return (c: string, op: string, v: unknown) => {
          if (c === "location") hasPlaceFilter = true;
          preds.push((r) => evalPostgrestNode(`${c}.${op}.${v}`, r) === false);
          return b;
        };
        if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "gt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] > v), b);
        if (prop === "lt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] < v), b);
        if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "is") return (c: string, v: any) => {
          if (c === "location") hasPlaceFilter = true;
          preds.push((r) => (v === "null" ? r[c] == null : String(r[c]) === String(v)));
          return b;
        };
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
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

// The reader's filters match nothing; the corpus holds rows one rung away (a job-type rung, and a place rung for a
// reader who asked for a city nothing is in). This is the shape the probe found live.
const FT_BLR = job(UID(1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN" });
const FT_PUNE = job(UID(2), { title: "Backend Developer", location: "Pune, India", country_code: "IN", country: "IN" });

let GET: (r: Request) => Promise<Response>;

const onePage = async (qs: string) => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=1${qs}`, {
    headers: { Authorization: "Bearer tok-free" },
  }));
  const body = await res.json();
  return { res, body, status: res.status, jobs: (body.jobs || []) as any[] };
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
  state.failRungReads = false;
  state.rungReads = 0;
  state.strictReads = 0;
  const jobs = [FT_BLR, FT_PUNE];
  state.tables = {
    jobs, jobs_public: jobs, subscriptions: [],
    user_preferences: [{ user_id: "u1", roles: [], experience_level: null, remote_preference: null, locations: [], employment_types: [], categories: [] }],
  };
});
afterEach(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

describe("a page that serves zero rows names why", () => {
  it("names the failed widening read on the header, not only in the body", async () => {
    // Strict read: contract roles, and every row in the corpus is full-time - nothing. The widening reads then fail,
    // which is the state the probe caught: the answer must not claim the list is empty, because nothing was read.
    // The place filter is what makes the strict read addressable: it carries the place predicate, every rung that
    // relaxes the place does not, and the fault is injected on the reads without it. That is the live shape exactly -
    // a rare city, so the strict pool is empty, and the place rung is the read that can answer.
    state.failRungReads = true;
    const { status, body, res, jobs } = await onePage("&jobType=contract&location=Imphal");

    expect(state.strictReads, "the strict read has to have answered, or this is the database-down arm").toBeGreaterThan(0);
    expect(state.rungReads, "the widening reads have to have been tried, or this proves nothing").toBeGreaterThan(0);
    expect(jobs.length, `a failed widening read answered ${jobs.length} rows; the cell needs the empty arm`).toBe(0);
    // The body already said why (22 Dec: degraded tail-unavailable, retryRead rung) and three cells pin it. What it did
    // not do was say it anywhere a header reader looks, which is how the live page read as silent to a probe that only
    // had the headers. Both places now say it, and neither claims the ladder was walked.
    expect(status).toBe(200);
    expect(body.degraded).toBe("tail-unavailable");
    expect(body.degradedRead).toBe("rung");
    expect(body.retryRead).toBe("rung");
    expect(body.ladder, "a rung that did not answer is not a ladder walked to its end").toBeUndefined();
    expect(res.headers.get("x-cm-degraded-reason"), "the header set has to carry the reason too").toBe("rung-unavailable");
  });

  it("names the ladder as exhausted when every rung answered and nothing matched", async () => {
    // No rows anywhere: the empty page is true. It still has to say the ladder was walked, or it reads exactly like
    // the page above - the one where nothing was read at all.
    state.tables = { ...state.tables, jobs: [], jobs_public: [] };
    const { status, body, res, jobs } = await onePage("&jobType=contract&location=Imphal");

    expect(jobs.length).toBe(0);
    expect(status).toBe(200);
    expect(body.ladder, "an empty page that walked the ladder must say so").toBe("exhausted");
    expect(body.ladderRungs?.length, "and name the rungs it walked").toBeGreaterThan(0);
    expect(res.headers.get("x-cm-relaxed"), "`none` claims nothing gave way; the ladder gave way").toBe("exhausted");
    expect(body.degraded, "an exhausted ladder is not a degraded read").toBeUndefined();
  });

  it("still serves the rung page when a rung answers, and says nothing about exhaustion", async () => {
    // The fix must not fire where the ladder works: the job-type rung answers with both rows, and the page is a
    // normal rung page - 200, rows, the rung named, no exhausted marker and no retry.
    const { status, body, res, jobs } = await onePage("&jobType=contract");
    expect(status).toBe(200);
    expect(jobs.length).toBeGreaterThan(0);
    expect(body.relaxed?.rungs).toEqual(["job_type"]);
    expect(body.ladder).toBeUndefined();
    expect(res.headers.get("x-cm-relaxed")).toBe("job_type");
  });
});
