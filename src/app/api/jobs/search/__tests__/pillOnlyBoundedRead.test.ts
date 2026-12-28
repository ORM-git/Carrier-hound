// Row 419: with SEARCH_SKIP_VERIFIED_FIRST_ENABLED off, a pill-only pick asked the relation for its whole matching set,
// because the verified order was dropped after the call's arguments were built. The fake runs the SQL function's own
// rules (pill, keyset, order, offset, limit), and the route's other filters run on what it returned, as PostgREST does.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const FLAG = "SEARCH_SKIP_VERIFIED_FIRST_ENABLED";
const state = vi.hoisted(() => ({ jobs: [] as any[], calls: [] as any[] }));

vi.mock("@supabase/supabase-js", () => {
  const read = (base: any[]) => {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<[string, boolean]> = [];
    let range: [number, number] = [0, Infinity];
    const run = () => {
      const data = base.filter((r) => preds.every((p) => p(r))).sort((a, b) => {
        for (const [col, asc] of orders) if (a[col] !== b[col]) return (a[col] > b[col] ? 1 : -1) * (asc ? 1 : -1);
        return 0;
      });
      return { data: data.slice(range[0], range[1] + 1), count: data.length, error: null };
    };
    const has = (c: string, p: string) => (r: any) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase());
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push(has(c, p)), b);
        if (prop === "or") return (e: string) => (preds.push((r) => matchesPostgrestOr(e, r)), b);
        if (prop === "order") return (c: string, o?: { ascending?: boolean }) => (orders.push([c, o?.ascending !== false]), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "limit") return (n: number) => ((range = [0, n - 1]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  };
  const relation = (a: any) => {
    state.calls.push(a);
    const rows = state.jobs
      .filter((r) => a.p_pill.includes(r.pill))
      .filter((r) => !a.p_after_set || r.posted_at < a.p_after_posted_at || (r.posted_at === a.p_after_posted_at && r.id < a.p_after_id))
      .sort((x, y) => (x.posted_at < y.posted_at ? 1 : -1));
    const from = a.p_offset ?? 0;
    return read(rows.slice(from, a.p_limit == null ? undefined : from + a.p_limit));
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null }) },
    from: (table: string) => read(table.startsWith("jobs") ? state.jobs : []),
    rpc: (name: string, a: any) =>
      name === "jobs_matching_job_function_filter" ? relation(a)
        : Promise.resolve({ data: name === "jobs_matching_job_function_pill_count" ? 60 : { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const ENV = [FLAG, "JOB_FUNCTION_PILL_FILTER_ENABLED", "SEARCH_STABLE_PAGINATION_ENABLED", "FEED_SESSION_SECRET"];
let search: (r: Request) => Promise<Response>;
const PILL = { p_category: null, p_section: null, p_pill: ["Backend Engineer"] };
const page = async (qs: string, session?: string): Promise<any> => (await search(new Request(
  `http://localhost/api/jobs/search?pageSize=10&eligibility=off&jobFunctionPill=Backend%20Engineer${qs}`,
  { headers: { Authorization: "Bearer tok", ...(session ? { "x-search-session": session } : {}) } },
))).json();
const next = (body: any) => `&cursor=${encodeURIComponent(body.nextCursor)}`;
const numbers = (body: any) => body.jobs.map((j: any) => Number(j.id.slice(-3)));

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);
beforeEach(() => {
  for (const k of ENV) delete process.env[k];
  process.env.JOB_FUNCTION_PILL_FILTER_ENABLED = "true";
  state.calls = [];
  // 60 pill rows, newest first. Every seventh is verified, every fifth is a contract role on Kafka.
  state.jobs = Array.from({ length: 60 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, pill: "Backend Engineer",
    title: i % 5 === 0 ? "Kafka Platform Engineer" : "Backend Engineer", job_type: i % 5 === 0 ? "contract" : "full-time",
    company: `Co ${i}`, company_id: `co_${i}`, companies: { name: `Co ${i}`, logo_url: null }, verified: i % 7 === 0,
    location: "Pune, India", country_code: "IN", category: "engineering", remote: false, remote_scope: "onsite",
    posted_at: new Date(Date.now() - i * 36e5).toISOString(), created_at: new Date().toISOString(),
    description: "", skills: [], top_keywords: [], status: "active", is_active: true,
  }));
});
afterAll(() => { for (const k of ENV) delete process.env[k]; });

describe("row 419: a pill-only pick asks the relation for one page", () => {
  const bounded = async () => {
    const first = await page("");
    const second = await page(next(first));
    const anchor = state.jobs[9];
    expect(state.calls).toEqual([
      { ...PILL, p_limit: 11, p_offset: 0, p_after_set: false, p_after_posted_at: null, p_after_id: null },
      { ...PILL, p_limit: 11, p_offset: 0, p_after_set: true, p_after_posted_at: anchor.posted_at, p_after_id: anchor.id },
    ]);
    // Verified first inside each page, and the pages follow each other.
    expect([numbers(first), numbers(second)]).toEqual([[1, 8, 2, 3, 4, 5, 6, 7, 9, 10], [15, 11, 12, 13, 14, 16, 17, 18, 19, 20]]);
  };

  it("with the flag off, the bounded arguments are built after the verified order is dropped", bounded);

  it("with the flag on, the bounded arguments and the rows are the ones it has today", async () => {
    process.env[FLAG] = "true";
    await bounded();
  });

  // The limit is inside the function and these filters are outside it, so a limit here would lose matches.
  it.each([["a job type", "&jobType=contract"], ["a keyword", "&q=kafka"], ["two keywords", "&q=kafka%20platform"]])(
    "with the flag off, a pill and %s still fills the page from every matching row", async (_name, qs) => {
      const body = await page(qs);
      expect(numbers(body).sort((a: number, b: number) => a - b)).toEqual([1, 6, 11, 16, 21, 26, 31, 36, 41, 46]);
    });

  it("with stable pagination on, page two of the session still serves its own rows", async () => {
    process.env.SEARCH_STABLE_PAGINATION_ENABLED = "true";
    process.env.FEED_SESSION_SECRET = "s".repeat(40);
    const first = await page("");
    const second = await page(next(first), first.session.continuation[0]);
    expect(numbers(second)).toHaveLength(10);
    expect(numbers(second).filter((n: number) => numbers(first).includes(n))).toEqual([]);
  });
});
