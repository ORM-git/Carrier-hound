// 23 Dec 2026, main's ladder rule: one rung clears one filter, a row carries one rung, and a page may relax at most
// one of the reader's "what" filters (job type, level, category).
//
// Cumulative clearing is what produced the page main rejected: a reader filtering Hospitality, Intern / New Grad,
// Part-time, remote and past 24 hours was served a full-time SENIOR data manager under a divider reading "More jobs
// outside Hospitality" (live read, build 4b66c77ada6b, screenshot cloud-browser-20261223-053050.png). Three of the
// reader's filters had given way and the page named one.
//
// These cells pin the rule where it is observable: at the query the route issues (which filters were still applied to
// the read that served the rows) and at the label it sends (x-cm-relaxed / relaxed.rungs). They also pin the price
// main accepted: a set whose nearest rows need two "what" relaxations answers empty, with the chips that produced it,
// rather than a page answering a different question.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Mode = "category-cleared" | "needs-two-what" | "job-type-then-category";

const state = vi.hoisted(() => ({
  queries: [] as { chain: string[]; served: number }[],
  mode: "category-cleared" as Mode,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

vi.mock("@supabase/supabase-js", () => {
  const row = (i: number) => ({
    id: `row-${i}`,
    title: `Engineer ${i}`,
    company: "Acme",
    company_id: null,
    location: "Bengaluru, Karnataka",
    remote: true,
    remote_scope: "worldwide",
    remote_eligibility: "worldwide",
    job_type: "part-time",
    salary_text: null,
    salary_min: null,
    salary_max: null,
    salary_period: null,
    currency: null,
    first_seen_at: "2026-12-23T04:00:00.000Z",
    last_seen_at: "2026-12-23T04:00:00.000Z",
    posted_at: "2026-12-23T04:00:00.000Z",
    created_at: "2026-12-23T04:00:00.000Z",
    status: "active",
    is_active: true,
    category: "engineering",
    country: "India",
    country_code: "IN",
    verified: true,
    apply_url: "https://example.invalid/apply",
    logo_url: null,
    description: "Build things.",
    skills: [],
  });

  /** How many rows the corpus holds for this read, given which of the reader's filters the read still applies. */
  function rowsFor(chain: string[]): number {
    const has = (needle: string) => chain.some((c) => c.toLowerCase().includes(needle));
    // The reader's three "what" filters, as they appear in the query the route builds: the job type clause names the
    // type, the level clause names the early-career words, the category clause names the category.
    const jobTypeApplied = has("part-time");
    const categoryApplied = has("hospitality");
    if (state.mode === "category-cleared") return categoryApplied ? 0 : 25;
    // Two relaxations at once: nothing short of dropping the job type AND the category reaches a row. Under the rule
    // this is the empty answer, and the cell below says so.
    if (state.mode === "needs-two-what") return !categoryApplied && !jobTypeApplied ? 25 : 0;
    // The job type rung finds a few rows, the category rung would find the rest. A page that takes both has relaxed
    // two "what" filters, which is the page that must not be built.
    if (!jobTypeApplied) return 10;
    return categoryApplied ? 0 : 25;
  }

  function from(table: string) {
    const chain: string[] = [];
    const b: any = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") {
            return (res: any) => {
              if (!table.startsWith("jobs")) return Promise.resolve({ data: [], count: 0, error: null }).then(res);
              const n = rowsFor(chain);
              state.queries.push({ chain: [...chain], served: n });
              const rows = Array.from({ length: n }, (_, i) => row(i + 1));
              return Promise.resolve({ data: rows, count: rows.length, error: null }).then(res);
            };
          }
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
          return (...args: any[]) => {
            chain.push(`${String(prop)}(${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(",")})`);
            return b;
          };
        },
      }
    );
    return b;
  }

  const client = {
    // A guest: no session, so the ladder's session gates are clear and this is the population the lane measures.
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;

// The reader's own question: Hospitality, Intern / New Grad, Part-time, remote, past 24 hours, country IN.
const URL_FILTERED =
  "http://localhost/api/jobs/search?page=1&pageSize=25&category=hospitality&jobType=part-time&level=intern&datePosted=24h&country_code=IN&remoteOnly=true";

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // A deadline with room for the rung walk: the windowed budget derives from it, and the ladder runs on whatever the
    // scan leaves. The reads here answer instantly, so this only has to be larger than the reserve plus a few rungs.
    SEARCH_QUERY_BUDGET_MS: "60000",
    JOBS_SEARCH_RESPONSE_DEADLINE_MS: "8000",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.queries = [];
  state.mode = "category-cleared";
});

afterAll(() => {
  delete process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS;
  delete process.env.SEARCH_QUERY_BUDGET_MS;
});

describe("one rung clears one filter (main, 23 Dec 2026)", () => {
  it("serves the category rung's rows with the job type and level still applied, and names only the category", async () => {
    const res = await GET(new Request(URL_FILTERED));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(25);

    // The label: the one filter that gave way, not every rung the walk touched on the way here. This is the
    // assertion the cumulative walk fails - it named job_type, seniority and category for the same page.
    expect(body.relaxed.rungs).toEqual(["category"]);
    expect(res.headers.get("x-cm-relaxed")).toBe("category");

    // The query: the read that served the rows still carried the reader's job type and level. A cumulative step
    // would have dropped all three, so these two lines are the difference between widening and changing the question.
    const served = state.queries.filter((q) => q.served > 0);
    expect(served.length).toBe(1);
    const chain = served[0].chain.join(" ").toLowerCase();
    expect(chain).toContain("part-time");
    expect(chain).toContain("intern");
    expect(chain).not.toContain("hospitality");
  }, 20000);

  it("answers empty when the nearest rows need two 'what' relaxations, instead of a page answering a different question", async () => {
    // The accepted price of the rule (main, 23 Dec 2026): an intern filtering part-time hospitality is not handed a
    // full-time senior data role. The honest empty state is the answer, and it must not be dressed up as a relaxed
    // page with nothing on it.
    state.mode = "needs-two-what";
    const res = await GET(new Request(URL_FILTERED));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs).toEqual([]);
    expect(body.relaxed).toBeUndefined();
    expect(res.headers.get("x-cm-relaxed")).toBeNull();
    // Nothing was served at all: no read reached a row, which is what "empty" means here.
    expect(state.queries.filter((q) => q.served > 0).length).toBe(0);
  }, 20000);

  it("labels every row with exactly the one filter it gave way on, even on a page two rungs fill", async () => {
    // Rule 2 at page scale: the job type rung finds 10 rows and the category rung finds the rest, and each row names
    // ONE filter - never the list of rungs the walk passed through to reach it. That list is what the cumulative walk
    // sent (job_type, seniority, category for a single row) and what the divider could not honestly describe.
    // Rule 3 - at most one "what" rung per page - is adopted and NOT enforced yet: a page that stops at a rung boundary
    // re-serves rows on the next page, because a rung reached mid-walk reads from its own top. This cell is the one
    // that changes when that ships: from "both rungs named, one per row" to "the page stops at the first".
    state.mode = "job-type-then-category";
    const res = await GET(new Request(URL_FILTERED));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(25);
    expect(body.relaxed.rungs).toEqual(["job_type", "category"]);
    expect(res.headers.get("x-cm-relaxed")).toBe("job_type,category");
    for (const job of body.jobs as any[]) {
      expect(job.tierProvenance.relaxations.length).toBe(1);
    }
    const served = state.queries.filter((q) => q.served > 0);
    // The first serving read still carried the category (job type cleared only), the second still carried the job
    // type (category cleared only). Neither read dropped both.
    expect(served[0].chain.join(" ").toLowerCase()).toContain("hospitality");
    expect(served[1].chain.join(" ").toLowerCase()).toContain("part-time");
  }, 20000);
});
