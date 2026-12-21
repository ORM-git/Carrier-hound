/**
 * The five rows the deadline fallback opens must be able to name their employer.
 *
 * Live, 20 Dec 2026, build 2475223960ae: a signed-in Free reader's deadline page carried five open rows and every one
 * of its 25 cards read "Verified Employer", so the page looked entirely masked - the open rows differed from the
 * masked ones only in their place and their empty pay slot. The picker had worked; the query never selected
 * `company`, so the open branch's `row.company` was undefined and it fell back to the same string the masked branch
 * hardcodes.
 *
 * Why the cases in deadlineFallbackOpenRows.test.ts stayed green while the page was not: their fixture returns every
 * column whatever the route asked for. The fixture here honours the select list and projects each row to it, so a
 * column the query does not fetch is a column the row does not have - which is the state the reader was in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const ROW_COUNT = 8;

function jobRows(n = ROW_COUNT) {
  // One clock for the whole fixture. These rows are meant to be interchangeable, and the fallback breaks a score tie on
  // posted_at, so a timestamp read per row let two of them straddle a millisecond and outrank row 1 - which moved the
  // open five to rows 2-6 on roughly one run in three. Frozen here so the cell pins the served order, not the clock.
  const stamp = new Date().toISOString();
  return Array.from({ length: n }, (_, i) => ({
    id: `job-${i + 1}`,
    title: `Engineer ${i + 1}`,
    company: `Company ${i + 1}`,
    company_id: `co_${i + 1}`,
    category: "engineering",
    remote: false,
    remote_scope: "onsite",
    job_type: "full-time",
    location: `City ${i + 1}, India`,
    country_code: "IN",
    country: "IN",
    salary_min: 100000 + i,
    salary_max: 120000 + i,
    currency: "INR",
    salary_period: "year",
    salary_text: "100k - 120k",
    source_type: "direct",
    source: "direct",
    status: "active",
    is_active: true,
    posted_at: stamp,
    created_at: stamp,
  }));
}

/**
 * A client that answers the way the database does: with the columns the route asked for and nothing else.
 * Every select list it is given is recorded, so a case can assert what the read asked for as well as what it got.
 */
function projectingClient(rows: any[], selects: string[][]) {
  const builder: any = {};
  let cols: string[] | null = null;
  const project = () =>
    rows.map((row) => {
      if (!cols) return { ...row };
      const out: any = {};
      for (const col of cols) {
        if (Object.prototype.hasOwnProperty.call(row, col)) out[col] = row[col];
      }
      return out;
    });
  const read = () => Promise.resolve({ data: project(), count: rows.length, error: null });
  builder.select = (list?: string) => {
    if (typeof list === "string") {
      cols = list
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      selects.push(cols);
    }
    return builder;
  };
  for (const method of ["eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
    builder[method] = () => builder;
  }
  builder.maybeSingle = read;
  builder.single = read;
  builder.then = (onFulfilled: any, onRejected: any) => read().then(onFulfilled, onRejected);
  builder.catch = () => builder;
  return { from: () => builder, rpc: () => builder, auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) } };
}

async function fallback(req: Request, resolved: any, rows = jobRows()) {
  const selects: string[][] = [];
  (globalThis as any).__mockSupabaseClient = projectingClient(rows, selects);
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  const timing = recommendationTiming(null);
  const res = await cheapDegradedResponse(
    req,
    timing,
    900,
    800,
    undefined,
    resolved,
    { server: [], stage: [], on: false },
    Date.now() + 3000,
  );
  return { res, body: await res.json(), selects };
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.LOCK_LOCATION_SALARY_ENABLED;
});

const signedIn = (url = "http://localhost/api/jobs/recommended?page=1&pageSize=25") =>
  new Request(url, { headers: { Authorization: "Bearer test-token" } });

describe("the deadline fallback's open rows name their employer", () => {
  it("asks for the employer when the page will open rows, and the five open rows carry it", async () => {
    const { body, selects } = await fallback(signedIn(), { isPro: false, userId: "u-1", answers: null });
    // The read itself carries the column. Without this the open branch's fallback is the only employer on the page.
    expect(selects.some((cols) => cols.includes("company"))).toBe(true);
    const open = body.jobs.filter((j: any) => j.comp_masked === false);
    expect(open).toHaveLength(5);
    expect(open.map((j: any) => j.company)).toEqual(["Company 1", "Company 2", "Company 3", "Company 4", "Company 5"]);
  });

  it("still masks every row past the five, so no masked row can name an employer", async () => {
    const { body } = await fallback(signedIn(), { isPro: false, userId: "u-1", answers: null });
    const masked = body.jobs.filter((j: any) => j.comp_masked === true);
    expect(masked).toHaveLength(ROW_COUNT - 5);
    // The safety argument, asserted rather than argued: the row may carry a company and the response still does not.
    for (const row of masked) expect(row.company).toBe("Verified Employer");
  });

  it("keeps a guest's read as narrow as it was and names nobody", async () => {
    const { body, selects } = await fallback(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25"), { isPro: null });
    expect(selects.some((cols) => cols.includes("company"))).toBe(false);
    expect(body.jobs.filter((j: any) => j.comp_masked === false)).toHaveLength(0);
    for (const row of body.jobs) expect(row.company).toBe("Verified Employer");
  });

  it("keeps the employer on a Pro page, which was never the broken one", async () => {
    const { body } = await fallback(signedIn(), { isPro: true, userId: "u-1", answers: null });
    expect(body.jobs.filter((j: any) => j.comp_masked === false)).toHaveLength(ROW_COUNT);
    expect(body.jobs[0].company).toBe("Company 1");
  });
});
