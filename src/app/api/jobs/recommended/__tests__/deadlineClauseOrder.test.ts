/**
 * The deadline fallback's query, recorded in the order it is assembled.
 *
 * This is the third of the three pins the clause-builder refactor asked for. The pool read and the cheap recent read
 * are pinned inside `route.test.ts`, where the route's own mock already records builder calls. The deadline fallback
 * builds its query in `deadlineFallback.ts`, on a client this file supplies, so its pin has to live here.
 *
 * Why this read gets a pin of its own: its dropped-filter list drifted once (it named the reader's country as dropped
 * while the read was still applying it), and its clause order is now produced by the plan in `readerClauses.ts`. A
 * plan that emits the same predicates in a different order is a different query to the planner - a behaviour change
 * with no failing cell unless the order itself is recorded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

function jobRows(n = 3) {
  return Array.from({ length: n }, (_, i) => ({
    id: `job-${i + 1}`,
    title: `Engineer ${i + 1}`,
    company: `Company ${i + 1}`,
    company_id: `co_${i + 1}`,
    category: "engineering",
    remote: false,
    remote_scope: "onsite",
    job_type: "full-time",
    location: "Chicago, Illinois, United States",
    country_code: "US",
    country: "US",
    salary_min: 150000 + i,
    salary_max: 180000 + i,
    currency: "USD",
    salary_period: "year",
    salary_text: "150k - 180k",
    source_type: "direct",
    source: "direct",
    status: "active",
    is_active: true,
    posted_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    skills: ["React", "TypeScript"],
    description: "Build things with React and TypeScript.",
  }));
}

/**
 * A client that records what the read asked for, in the order it asked. Every builder method chains, the terminal
 * `then`/`single` answers with the rows, and `calls` is what the cell asserts on.
 */
function recordingClient(rows: any[]) {
  const calls: string[] = [];
  const result = () => Promise.resolve({ data: rows, count: rows.length, error: null });
  const from = (table: string) => {
    const builder: any = {};
    const chain = (name: string) => (...args: any[]) => {
      calls.push(`${table}.${name}(${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(",")})`);
      return builder;
    };
    for (const method of ["select", "eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
      builder[method] = chain(method);
    }
    builder.maybeSingle = () => result();
    builder.single = () => result();
    builder.then = (onF: any, onR: any) => result().then(onF, onR);
    builder.catch = () => builder;
    return builder;
  };
  return {
    calls,
    client: { from, rpc: () => from("rpc"), auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) } },
  };
}

const ALL_FILTERS =
  "?page=1&pageSize=25&location=Chicago&country=US&jobType=full-time&level=senior&workModel=remote&datePosted=7d&salaryMin=150000&category=engineering";

async function run(query: string) {
  const { calls, client } = recordingClient(jobRows());
  (globalThis as any).__mockSupabaseClient = client;
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  const req = new Request(`http://localhost/api/jobs/recommended${query}`, {
    headers: { Authorization: "Bearer test-token" },
  });
  const res = await cheapDegradedResponse(
    req,
    recommendationTiming(null),
    900,
    800,
    undefined,
    { isPro: false, userId: "u-1", answers: { roles: ["Engineer"], experienceLevel: "senior" } },
    { server: [], stage: [], on: false },
    Date.now() + 5000
  );
  return { calls, res, body: await res.json() };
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

describe("the deadline read's query is pinned, in order", () => {
  it("a reader with every filter set gets the plan's order: category, location, job type, seniority, eligibility, salary", async () => {
    const { calls } = await run(ALL_FILTERS);
    const read = calls.filter((c) => c.startsWith("jobs."));
    // The reads this path makes before its own: the answers cache and the entitlement probe. Only the jobs read is
    // pinned, and the assertion below fails loudly if that read stops being identifiable.
    expect(read.length).toBeGreaterThan(0);
    const sequence = read.map((c) => c.replace(/^jobs\./, "").replace(/\(.*$/, ""));
    expect(sequence).toEqual([
      "select",
      "or", // VISIBLE_SOURCE_FILTER
      "eq", // status
      "eq", // is_active
      "in", // category
      "or", // location
      "or", // job type
      "or", // level
      "or", // eligibility subset
      "gte", // salary floor
      "order", // posted_at
      "order", // id
      "limit",
    ]);
    // The clauses themselves, not only their method names: a plan that reordered them would keep the sequence above
    // and still build a different query.
    const clauses = read.map((c) => c.replace(/^jobs\.[a-z]+\(/, "").replace(/\)$/, ""));
    expect(clauses[4]).toContain('category,["software","engineering"');
    expect(clauses[5]).toContain("location.ilike.%chicago%");
    expect(clauses[6]).toContain("job_type.eq.full-time");
    expect(clauses[7]).toContain("title.ilike.%senior%");
    expect(clauses[8]).toContain("country_code");
    expect(clauses[9]).toBe("salary_min,150000");
  });

  it("a reader with no filters gets no filter clauses, and the read still names its order", async () => {
    const { calls } = await run("?page=1&pageSize=25");
    const read = calls.filter((c) => c.startsWith("jobs."));
    const sequence = read.map((c) => c.replace(/^jobs\./, "").replace(/\(.*$/, ""));
    expect(sequence).toEqual(["select", "or", "eq", "eq", "order", "order", "limit"]);
  });

  it("work model and date are absent from the query, and the answer names them", async () => {
    // The other half of the pin: what this read does not carry is a decision, and the response has to say so rather
    // than serving rows that ignore the filter silently.
    const { calls, body } = await run(ALL_FILTERS);
    const joined = calls.join(" | ");
    expect(joined).not.toContain("remote.eq.true");
    expect(joined).not.toContain("posted_at.gte");
    expect(body.relaxed?.rungs ?? []).toEqual(expect.arrayContaining(["work_model", "date"]));
  });
});

// The taxonomy, which this read never carried: a fallback page served "newest jobs from anywhere" under a banner that
// said only the ORDER had changed. Measured live 24 Dec on the Pro account - ?jobFunctionCategory=Healthcare returned
// 200, degraded "deadline-fallback", 25 rows, none of them healthcare. These two cells lock the clause that shipped.
describe("the deadline read carries the reader's job function", () => {
  it("a category pick reaches the cheap read as a column predicate", async () => {
    const { calls } = await run("?jobFunctionCategory=Healthcare&pageSize=25");
    const recorded = JSON.stringify(calls);
    expect(recorded).toContain("job_function_category");
    expect(recorded).toContain("Healthcare");
  });

  it("a section-only pick reaches it too, which is the case a category-only filter would have missed", async () => {
    const { calls } = await run("?jobFunctionSection=Backend%20Engineering&pageSize=25");
    const recorded = JSON.stringify(calls);
    expect(recorded).toContain("job_function_section");
    expect(recorded).toContain("Backend Engineering");
  });

  // Audit, 25 Dec: this read parsed the names without the case resolution the pool got in 96af40a1, so a lowercase pick
  // matched nothing here and only here.
  it("a pick in another case is resolved to the definition's spelling", async () => {
    const { calls } = await run("?jobFunctionCategory=healthcare&pageSize=25");
    const recorded = JSON.stringify(calls);
    expect(recorded).toContain("job_function_category");
    expect(recorded).toContain("Healthcare");
    expect(recorded).not.toContain('["healthcare"]');
  });

  // A pill needs the pill-map join, which this read cannot express. It fell through unfiltered at first, and was then
  // refused with an error card. Since row 567 it is read as the section that holds it, and the answer names the job
  // function as the filter that gave way. A pill with no section is still refused (pillBackupRead.test.ts).
  it("a pick that carries a pill is read as its section and named, never answered with rows that ignore it", async () => {
    const { calls, res, body } = await run("?jobFunctionPill=Clinical%20Research%20Associate&pageSize=25");
    expect(res.status).toBe(200);
    const pillClauses = calls.filter((c) => c.includes("job_function_section"));
    expect(pillClauses.length).toBeGreaterThan(0);
    expect(pillClauses.join()).not.toContain("[]");
    expect(body.relaxed?.labels ?? []).toContain("Job function");
  });
});

