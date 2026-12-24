/**
 * The deadline fallback serves the same page as the ranked path, so it opens the same rows.
 *
 * Owner rule, 19 Dec: signed in and not Pro, exactly five rows of page one are open per category and every other row
 * is masked - with a resume, without one, with a score, without one. The count is the rule.
 *
 * Live that day, in one afternoon, three shapes were wrong in three directions: the ranked page opened five, the
 * deadline fallback opened none (every card masked), and a page served after a resume opened all of them. These cases
 * pin the fallback's count and fail on zero and on all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const ROW_COUNT = 8;

function jobRows(n = ROW_COUNT) {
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
    apply_url: `https://employer${i + 1}.example/jobs/${i + 1}`,
    posted_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
  }));
}

const selects: string[] = [];
// THROWAWAY DIAGNOSTIC (22 Dec 2026): the .or() expression this file's read states.
const ors: string[] = [];

function fakeClient(rows: any[]) {
  const builder: any = {};
  const read = () => Promise.resolve({ data: rows, count: rows.length, error: null });
  for (const method of ["select", "eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
    builder[method] = (arg?: string) => {
      // The column list is the half a mock cannot show by returning rows: this fake hands back whole row objects
      // whatever is selected, so a select that omits apply_url would still pass a cell that only reads the rows.
      if (method === "select" && typeof arg === "string") selects.push(arg);
      if (method === "or" && typeof arg === "string") ors.push(arg);
      return builder;
    };
  }
  builder.maybeSingle = read;
  builder.single = read;
  builder.then = (onFulfilled: any, onRejected: any) => read().then(onFulfilled, onRejected);
  builder.catch = () => builder;
  return { from: () => builder, rpc: () => builder, auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) } };
}

/**
 * A fake that HONOURS the predicates the read states, and counts how many reads happened (21 Dec 2026).
 *
 * The plain fake above returns its rows whatever is asked, which is fine for asserting what the answer says and useless
 * for asserting what the read did: a two-step fix that never re-read would pass every cell written against it. This one
 * applies `.or()` through the same PostgREST matcher the route's own tests use, plus `.eq()` and `.gte()`, so a clause
 * that matches nothing genuinely serves nothing.
 */
function filteringClient(rows: any[]) {
  const client = { reads: 0 };
  // A fresh builder per `from()` call: one shared predicate list would carry an earlier table's filters into the jobs
  // read and quietly empty it. Only jobs reads are filtered and counted; every other table answers the way the plain
  // fake above does, because these cells are not about them.
  const makeBuilder = (table: string) => {
    const isJobs = table.startsWith("jobs");
    const predicates: Array<(r: any) => boolean> = [];
    const builder: any = {};
    const run = () => {
      if (isJobs) client.reads += 1;
      const data = isJobs ? rows.filter((r) => predicates.every((p) => p(r))) : rows;
      return Promise.resolve({ data, count: data.length, error: null });
    };
    for (const method of ["select", "in", "order", "range", "limit", "is", "not", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
      builder[method] = () => builder;
    }
    builder.or = (expr: string) => (predicates.push((r) => matchesPostgrestOr(expr, r)), builder);
    builder.eq = (c: string, v: unknown) => (predicates.push((r) => r[c] === v), builder);
    builder.gte = (c: string, v: unknown) => (predicates.push((r) => r[c] != null && Number(r[c]) >= Number(v)), builder);
    builder.maybeSingle = run;
    builder.single = run;
    builder.then = (ok: any, err: any) => run().then(ok, err);
    builder.catch = () => builder;
    return builder;
  };
  return { client, from: (t: string) => makeBuilder(t), rpc: () => makeBuilder("jobs"), auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) } };
}

async function fallback(req: Request, resolved: any, rows = jobRows()) {
  (globalThis as any).__mockSupabaseClient = fakeClient(rows);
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
  return { res, body: await res.json() };
}

beforeEach(() => {
  selects.length = 0;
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

describe("what the deadline fallback says it gave up", () => {
  it("names the filters that stopped applying and never the country, which still bounds the read", async () => {
    // Live on d1ff6df167c3 and again on d6afe22b731e: a San Francisco full-time read answered
    // relaxed ["job_type","other_countries"] while the same read still applied the reader's country through its
    // eligibility filter. The header is what the page and the cards are read from, so it may only name what actually
    // stopped applying: job type, seniority, work model, date. The country is not one of them.
    const url = "http://localhost/api/jobs/recommended?page=1&pageSize=25&country_code=US&country=US&jobType=full-time&level=senior&datePosted=7d";
    const { res, body } = await fallback(signedIn(url), { isPro: false, userId: "u-1", answers: null });
    // 21 Dec 2026: job type and seniority are APPLIED by this read now, so they no longer stop applying and must not be
    // named. What the cell still proves is the half that was wrong live: the country is never named, and only what
    // actually gave way is.
    expect(body.relaxed.rungs).toEqual(["date"]);
    expect(body.relaxed.labels).toEqual(["Date posted"]);
    expect(res.headers.get("x-cm-relaxed")).toBe("date");
    expect(body.relaxed.rungs).not.toContain("other_countries");
  });

  it("a typed filter that serves nothing is given way once, and the header names it", async () => {
    // The mechanism, not the outcome: the first read carries the reader's job type and serves nothing, the second read
    // drops it and serves rows, and the header names exactly that. On the predicate-blind fake above this cell would
    // pass even if the re-read never happened, which is why it runs on the filtering one and counts the reads.
    const rows = jobRows(2).map((r, i) => ({ ...r, job_type: i === 0 ? "contract" : "part-time" }));
    const { client, ...db } = filteringClient(rows);
    (globalThis as any).__mockSupabaseClient = db;
    const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
    const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
    const res = await cheapDegradedResponse(
      signedIn("http://localhost/api/jobs/recommended?page=1&pageSize=25&jobType=full-time"),
      recommendationTiming(null),
      900,
      800,
      undefined,
      { isPro: false, userId: "u-1", answers: null },
      { server: [], stage: [], on: false },
      Date.now() + 3000,
    );
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(res.headers.get("x-cm-relaxed"), "the header names the filter that gave way").toBe("job_type");
    expect(body.relaxed?.rungs).toEqual(["job_type"]);
    expect(client.reads, "the second read happened - without it this cell proves nothing").toBe(2);
  });

  it("says none when the reader picked nothing that this read cannot carry", async () => {
    const { res, body } = await fallback(signedIn(), { isPro: false, userId: "u-1", answers: null });
    expect(body.relaxed).toBeUndefined();
    expect(res.headers.get("x-cm-relaxed")).toBe("none");
  });
});

describe("the deadline fallback opens exactly five rows for a signed-in Free reader", () => {
  it("opens the first five and masks the rest", async () => {
    const { body } = await fallback(signedIn(), { isPro: false, userId: "u-1", answers: null });
    expect(body.jobs).toHaveLength(ROW_COUNT);
    const open = body.jobs.filter((j: any) => j.comp_masked === false);
    const masked = body.jobs.filter((j: any) => j.comp_masked === true);
    // Exactly five: this fails on zero and on all.
    expect(open).toHaveLength(5);
    expect(masked).toHaveLength(ROW_COUNT - 5);
    // The open rows are the first five AS SERVED, and they keep the employer, the place and the pay.
    //
    // The rule is the boundary, not the identity of the rows. This used to pin literal ids (job-1..job-5), and that
    // made the cell fail when a shard served the same eight rows starting one later: received job-2..job-6 with five
    // open and three masked, so the rule held and only the ids moved. The read's ORDER BY ends in `id`, a unique key,
    // so the served order is deterministic and is the order this cell should be written against - pinning the
    // fixture's order instead tests the plan, not the rule.
    const served = body.jobs.map((j: any) => j.id);
    // THROWAWAY DIAGNOSTIC (22 Dec 2026): what was served, what was opened, what the read asked for.
    console.log("[DIAG-OPENROWS] " + JSON.stringify({ servedIds: body.jobs.map((j: any) => j.id), openIds: open.map((j: any) => j.id), maskedIds: masked.map((j: any) => j.id), ors, lastSelects: selects.slice(-3), rowCountConstant: ROW_COUNT }));
    expect(open.map((j: any) => j.id)).toEqual(served.slice(0, 5));
    expect(masked.map((j: any) => j.id)).toEqual(served.slice(5));
    for (const j of open) {
      expect(j.company, `${j.id} lost its employer`).toMatch(/^Company \d+$/);
      expect(j.location, `${j.id} lost its place`).toMatch(/^City \d+, India$/);
      expect(String(j.salary ?? ""), `${j.id} lost its pay`).toMatch(/\d/);
    }
    // And each open card carries its own apply destination, not just a field in a type: the five open cards are real
    // cards, and without this their apply affordance fell through to the detail page instead of the employer's site.
    // Its own destination, checked row by row, so this holds whatever order the read served.
    for (const j of open) {
      const n = j.id.split("-")[1];
      expect(j.applyUrl, `${j.id} carries another row's destination`).toBe(`https://employer${n}.example/jobs/${n}`);
    }
    // And the destination is the row's own host, not just "something is there": the card draws its affordance from
    // applyDestination, so a URL with an empty classification would still leave the card with nothing to draw.
    for (const j of open) {
      expect(j.applyDestination?.domain, `no destination for ${j.applyUrl}`).toBe(new URL(j.applyUrl).hostname);
    }
    // The select asked for it, which the row assertion above cannot prove: the fake client returns whole rows
    // whatever the column list says, so a select without apply_url would still hand the mapping a value.
    expect(
      selects.some((cols) => cols.includes("apply_url")),
      `no read selected apply_url: ${selects.join(" | ")}`,
    ).toBe(true);
    // The masked rows carry none of it.
    expect(masked[0].company).toBe("Verified Employer");
    // Including the apply link, and including its destination: a masked card is not a card a reader can act on, so it
    // must carry no link AND no affordance - an affordance pointing nowhere is the same lie as a link to the detail
    // page that pretends to be the employer's site.
    expect(masked.every((j: any) => j.applyUrl === "")).toBe(true);
    expect(masked.every((j: any) => j.applyDestination?.kind === "unknown" && j.applyDestination?.domain === null)).toBe(true);
    expect(masked[0].location).toBe("");
    expect(masked[0].salary).toBe("");
  });

  it("keeps the count at five when a resume is present", async () => {
    const answers = {
      resumeProfile: {
        skills: ["JavaScript", "TypeScript"],
        yearsOfExperience: 1.5,
        preferredRoles: ["Engineer"],
        jobTitles: ["Engineer"],
        seniority: null,
      },
    };
    const { body } = await fallback(signedIn(), { isPro: false, userId: "u-1", answers });
    expect(body.jobs.filter((j: any) => j.comp_masked === false)).toHaveLength(5);
    expect(body.jobs.filter((j: any) => j.comp_masked === true)).toHaveLength(ROW_COUNT - 5);
  });

  it("opens nothing for a guest", async () => {
    const { body } = await fallback(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25"), { isPro: null });
    expect(body.jobs.filter((j: any) => j.comp_masked === false)).toHaveLength(0);
    expect(body.jobs.filter((j: any) => j.comp_masked === true)).toHaveLength(ROW_COUNT);
  });

  it("opens everything for a Pro reader", async () => {
    const { body } = await fallback(signedIn(), { isPro: true, userId: "u-1", answers: null });
    expect(body.jobs.filter((j: any) => j.comp_masked === false)).toHaveLength(ROW_COUNT);
  });

  it("opens five, not more, when the page carries fewer rows than the cap", async () => {
    const { body } = await fallback(signedIn(), { isPro: false, userId: "u-1", answers: null }, jobRows(3));
    expect(body.jobs.filter((j: any) => j.comp_masked === false)).toHaveLength(3);
  });
});
