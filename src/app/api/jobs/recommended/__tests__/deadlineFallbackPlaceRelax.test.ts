/**
 * The deadline answer widens the reader's location instead of answering 503 (22 Dec 2026).
 *
 * Live, 22 Dec, on build c3f86680, a signed-in New York read: 503, `degraded: deadline-empty`, 0 rows,
 * `Retry-After: 2`, and the handler's own last-resort read marked `lastresort;dur=0` - a read that never ran, because
 * the budget was already gone by the time the branch was reached. The deadline answer then made its own read, got rows,
 * and dropped every one of them at `locationAdmitsRow`, with nothing behind that drop. A reader who was told "New York"
 * got an error page, and the owner's rule is that a reader gets rows or a retry, never a blank page.
 *
 * So the deadline answer now makes ONE widened attempt when its first read serves nothing and the reader set a
 * location: the same read with the location dropped, the country and the category still bounding it. These cells pin
 * that attempt, the report that has to accompany it, and the two cases where it must not happen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

/** Rows in a place the reader did not ask for. The SQL location prefilter excludes them; only a read without the
 *  location can serve them, which is exactly what the widening is. */
function rowsInAustin(n = 8) {
  return Array.from({ length: n }, (_, i) => ({
    id: `job-${i + 1}`,
    title: `Engineer ${i + 1}`,
    company: `Company ${i + 1}`,
    company_id: `co_${i + 1}`,
    category: "engineering",
    remote: false,
    remote_scope: "onsite",
    job_type: "full-time",
    location: "Austin, Texas, United States",
    country_code: "US",
    country: "US",
    salary_min: 100000 + i,
    salary_max: 120000 + i,
    currency: "USD",
    salary_period: "year",
    salary_text: "100k - 120k",
    source_type: "direct",
    source: "direct",
    status: "active",
    is_active: true,
    apply_url: `https://employer${i + 1}.example/jobs/${i + 1}`,
    posted_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
  }));
}

/**
 * A fake that honours the predicates the read states and counts the reads.
 *
 * The predicate-blind fake a few of this route's tests use would pass this cell whether or not the second read ever
 * happened, because it hands back its rows whatever is asked - so the count and the filtering are the point here.
 */
function filteringClient(rows: any[]) {
  const client = { reads: 0 };
  const makeBuilder = (table: string) => {
    const isJobs = table.startsWith("jobs");
    const predicates: Array<(r: any) => boolean> = [];
    const builder: any = {};
    const run = () => {
      if (isJobs) client.reads += 1;
      const data = isJobs ? rows.filter((r) => predicates.every((p) => p(r))) : rows;
      return Promise.resolve({ data, count: data.length, error: null });
    };
    for (const method of ["select", "in", "order", "range", "limit", "is", "not", "lte", "filter", "match", "returns", "abortSignal"]) {
      builder[method] = () => builder;
    }
    builder.or = (expr: string) => (predicates.push((r) => matchesPostgrestOr(expr, r)), builder);
    builder.eq = (c: string, v: unknown) => (predicates.push((r) => r[c] === v), builder);
    builder.gte = (c: string, v: unknown) => (predicates.push((r) => r[c] != null && Number(r[c]) >= Number(v)), builder);
    builder.ilike = (c: string, pattern: string) => {
      const needle = pattern.replace(/%/g, "").toLowerCase();
      predicates.push((r) => String(r[c] ?? "").toLowerCase().includes(needle));
      return builder;
    };
    builder.maybeSingle = run;
    builder.single = run;
    builder.then = (ok: any, err: any) => run().then(ok, err);
    builder.catch = () => builder;
    return builder;
  };
  return { client, from: (t: string) => makeBuilder(t), rpc: () => makeBuilder("jobs"), auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) } };
}

const NEW_YORK = "http://localhost/api/jobs/recommended?page=1&pageSize=25&location=New%20York&country_code=US&country=US";
const signedIn = (url = NEW_YORK) => new Request(url, { headers: { Authorization: "Bearer test-token" } });

async function call(url: string, roomMs: number, resolved: any = { isPro: false, userId: "u-1", answers: null }) {
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  const res = await cheapDegradedResponse(
    signedIn(url),
    recommendationTiming(null),
    6500,
    6500,
    undefined,
    resolved,
    { server: [], stage: [], on: false },
    Date.now() + roomMs,
  );
  return { res, body: await res.json(), timing: res.headers.get("Server-Timing") ?? "" };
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

describe("a location filter that empties the deadline read is given way once", () => {
  it("serves the rows the location was hiding, and says the location gave way", async () => {
    const { client, ...db } = filteringClient(rowsInAustin());
    (globalThis as any).__mockSupabaseClient = db;
    const { res, body, timing } = await call(NEW_YORK, 3000);

    // Before this change the same request was a 503 with 0 rows and `Retry-After: 2`, on this exact shape of data.
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.degraded).toBe("deadline-fallback");
    // Rows or a retry, never a blank page - and here it is rows.
    expect(res.headers.get("Retry-After")).toBeNull();
    // The widened read is the second one: without it this cell would pass on the old code, where the location bounded
    // the only read there was.
    expect(client.reads, "the widened read happened").toBe(2);
    // And the reader is told. A page of country-wide rows presented as a New York feed is worse than the 503, because
    // nothing on the card would say the filter was relaxed.
    expect(res.headers.get("x-cm-relaxed")).toBe("place");
    expect(body.relaxed?.rungs).toEqual(["place"]);
    expect(body.relaxed?.labels).toEqual(["Location"]);
    // The widening is visible in the instrument as this answer's own mark, not the handler's.
    expect(timing).toContain('desc="place given way"');
  });

  it("does not attempt the read it cannot pay for, and the retryable 503 stands", async () => {
    const { client, ...db } = filteringClient(rowsInAustin());
    (globalThis as any).__mockSupabaseClient = db;
    // Less room left than the read needs. A read started here would answer null on its own timer, and a null read is
    // indistinguishable from an empty table - which is how the 22 Dec 503 came to look like a read that found nothing.
    const { res, body, timing } = await call(NEW_YORK, 100);

    expect(res.status).toBe(503);
    expect(body.degraded).toBe("deadline-empty");
    expect(res.headers.get("Retry-After")).toBe("2");
    expect(res.headers.get("x-cm-relaxed")).toBe("none");
    expect(client.reads, "no read was attempted with no room to pay for it").toBe(1);
    // Named rather than silent: room, not emptiness, is why the location still bounded this answer.
    expect(timing).toContain('desc="place kept no room"');
  });

  it("gives way to the softer rung first, and keeps the city", async () => {
    // A reader who set both a city and a job type: the job type opens first (relaxationLadder's order), the city stays.
    // Serving another city's rows here would be answering a question the reader did not ask, and it is the exact live
    // failure the route test pins. The place is not named, because it did not give way.
    const rows = rowsInAustin().map((r) => ({ ...r, location: "New York, NY", job_type: "contract" }));
    const { client, ...db } = filteringClient(rows);
    (globalThis as any).__mockSupabaseClient = db;
    const url = `${NEW_YORK}&jobType=full-time`;
    const { res, body } = await call(url, 3000);

    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(res.headers.get("x-cm-relaxed")).toBe("job_type");
    expect(body.relaxed?.rungs).toEqual(["job_type"]);
    for (const job of body.jobs) expect(job.location === "" || job.location.includes("New York")).toBe(true);
    expect(client.reads, "one retry, and it dropped the softer rung only").toBe(2);
  });

  it("never widens twice: an empty widened read is the genuinely-nothing case", async () => {
    const { client, ...db } = filteringClient([]);
    (globalThis as any).__mockSupabaseClient = db;
    const { res, body } = await call(NEW_YORK, 3000);

    expect(res.status).toBe(503);
    expect(body.degraded).toBe("deadline-empty");
    // First read, then the one widened read, and no cascade behind it.
    expect(client.reads).toBe(2);
  });
});

describe("the widened rows take the row path unchanged", () => {
  it("still masks to the reader's plan and still opens exactly five", async () => {
    const { ...db } = filteringClient(rowsInAustin());
    (globalThis as any).__mockSupabaseClient = db;
    const { res, body } = await call(NEW_YORK, 3000);

    expect(res.status).toBe(200);
    expect(body.jobs).toHaveLength(8);
    const open = body.jobs.filter((j: any) => j.comp_masked === false);
    const masked = body.jobs.filter((j: any) => j.comp_masked === true);
    // A widened row is still a row: it is masked, opened and scored by the same code as any other, so the count is
    // the rule here too - this fails on zero and on all.
    expect(open).toHaveLength(5);
    expect(masked).toHaveLength(3);
    // The count is the rule; which five is the picker's business, and it keeps its own state per category and page,
    // so naming an id here would make this cell depend on what another file in the same worker did first.
    expect(open.every((j: any) => j.company.startsWith("Company "))).toBe(true);
    expect(open.every((j: any) => j.applyUrl !== "")).toBe(true);
    expect(masked[0].company).toBe("Verified Employer");
    expect(masked.every((j: any) => j.applyUrl === "")).toBe(true);
    // A guest-shaped Free reader still has the place withheld from a masked card, even though the place is exactly
    // what this answer widened. The widening is reported in the header, not leaked onto a card.
    expect(masked[0].location).toBe("");
  });
});

describe("the widening is decided per request", () => {
  it("two requests in flight do not share it", async () => {
    const { ...db } = filteringClient(rowsInAustin());
    (globalThis as any).__mockSupabaseClient = db;
    // One request can pay for the widened read and one cannot. If the decision lived anywhere but in the call, both
    // would take the same path - a module-level flag would make the second inherit the first's answer.
    const [roomy, tight] = await Promise.all([call(NEW_YORK, 3000), call(NEW_YORK, 100)]);
    expect(roomy.res.status).toBe(200);
    expect(roomy.res.headers.get("x-cm-relaxed")).toBe("place");
    expect(tight.res.status).toBe(503);
    expect(tight.res.headers.get("x-cm-relaxed")).toBe("none");
    expect(tight.res.headers.get("Retry-After")).toBe("2");
  });
});

/**
 * A degraded deadline answer keeps the word the reader typed (25 Dec 2026).
 *
 * This path carried the category, the location, the job type, the seniority, the eligibility subset and the salary
 * floor, and not the search term. So a search that reached the deadline was answered with the newest rows in the
 * corpus under the reader's own query - the page said there are no nurses and showed a warehouse job. The cheap recent
 * read had the same hole; both are fixed by the same clause (lib/jobs/searchTermClause.ts, carried through the
 * readerClauses plan). This cell is red before that clause exists.
 */
describe("the deadline answer serves only rows that contain the term", () => {
  const row = (id: string, title: string, category: string) => ({
    id, title, company: `Company ${id}`, company_id: `co_${id}`, category,
    job_type: "full-time", location: "Austin, Texas, United States", country_code: "US",
    country: "United States", remote: false, remote_scope: "onsite", remote_eligibility: null,
    status: "active", is_active: true, verified: true,
    posted_at: new Date().toISOString(), created_at: new Date().toISOString(),
    salary_min: 90000, salary_max: 120000, currency: "USD", salary_period: "year",
    salary_text: "$90k - $120k", apply_url: `https://careers.example.com/${id}`,
    description: `Description ${id}`, skills: ["Triage"], logo_url: `https://cdn.example.com/${id}.png`,
  });
  const SEARCH_URL = "http://localhost/api/jobs/recommended?page=1&pageSize=5&search=Nurse";

  it("keeps the term, and does not fall back to the newest rows in the corpus", async () => {
    const nurses = Array.from({ length: 2 }, (_, i) => row(`nurse-${i}`, `Nurse ${i}`, "healthcare"));
    const others = Array.from({ length: 4 }, (_, i) => row(`other-${i}`, `Warehouse Associate ${i}`, "logistics"));
    const { client, ...db } = filteringClient([...others, ...nurses]);
    (globalThis as any).__mockSupabaseClient = db;
    const { res, body } = await call(SEARCH_URL, 3000);
    expect(res.status).toBe(200);
    expect(body.jobs.length).toBeGreaterThan(0);
    for (const job of body.jobs) expect(String(job.title)).toMatch(/Nurse/);
    expect(body.jobs.some((job: any) => String(job.id).startsWith("other-"))).toBe(false);
  });
});
