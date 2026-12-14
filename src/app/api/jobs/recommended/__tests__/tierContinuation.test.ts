// Row 71 tier continuation in /api/jobs/recommended, behind TIER_CONTINUATION_ENABLED (ships on; an explicit
// false turns it off). Owner, 13 Dec: the rung order is src/lib/jobs/relaxationLadder.ts, category second to last.
// Mocked Supabase only (same evaluation approach as route.test.ts); never a real database.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, afterAll } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>, jobQueries: 0, failJobsQueryNo: 0, hangJobsQueryNo: 0,
  // A jobs read that answers late, so the route's own "is the strict pool slow" arithmetic can be exercised.
  slowJobsQueryNo: 0, slowMs: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    const run = () => {
      if (table.startsWith("jobs")) {
        state.jobQueries += 1;
        if (state.failJobsQueryNo === state.jobQueries) return { data: null, error: { message: "injected tier failure" } };
        // A query that never settles: the shape a statement timeout or a stalled connection takes here.
        if (state.hangJobsQueryNo === state.jobQueries) return new Promise(() => {}) as any;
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
        if (prop === "then") {
          return (res: any, rej: any) => {
            const out = run();
            const delay = state.slowJobsQueryNo === state.jobQueries ? state.slowMs : 0;
            const settled = delay > 0 ? new Promise((r) => setTimeout(() => r(out), delay)) : Promise.resolve(out);
            return settled.then(res, rej);
          };
        }
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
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
      // tok-user-no-answers is the reader with no onboarding answers and no resume, which the guest-shaped cases need
      // now that a guest is refused before the feed is built (owner, 13 Dec: "login jaroori he").
      if (t === "tok-free") return { data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null };
      if (t === "tok-user-no-answers") return { data: { user: { id: "u_no_answers", email: "no-answers@example.com", user_metadata: {} } }, error: null };
      return { data: { user: null }, error: { message: "invalid" } };
    } },
    from,
  };
  return { createClient: () => client };
});
// Owner, 14 Dec: the read that decides whether the list goes on has to be makeable-not-answer in a test, at the read
// boundary rather than by counting queries. ladderTailRead is that seam for the page-number tail; the cursor page's
// terminal read now goes through it too, so both can be made to fail the same way.
const ladderTail = vi.hoisted(() => ({ fail: false }));
vi.mock("@/lib/jobs/ladderTailRead", () => ({
  readLadderTail: async (run: () => Promise<any>) => {
    if (ladderTail.fail) throw new Error("injected: the terminal read did not answer");
    return await run();
  },
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const DAY = 864e5;
const base = Date.now() - 5 * DAY;
const job = (id: string, o: Record<string, unknown>) => ({
  id, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  salary_min: 100000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$100k - $120k",
  source_type: "direct", source: "direct", status: "active", is_active: true, posted_at: new Date(base).toISOString(), created_at: new Date(base).toISOString(), ...o,
});
// Strict tier: frontend roles in India. "unknown" is the known job's twin with every requirement field unknown (row 50).
const KNOWN = job("t0-known", { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN" });
const UNKNOWN = job("t0-unknown", { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", job_type: null, salary_min: null, salary_max: null, salary_text: null, currency: null, salary_period: null, remote_scope: null, remote_eligibility: null });
const GEO = job("t1-us-frontend", { title: "Frontend Developer", location: "Austin, TX", country_code: "US", country: "US", posted_at: new Date(base + DAY).toISOString() });
const OCC = job("t2-in-sales", { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN" });
const OCC_US = job("t2-us-sales", { title: "Sales Manager", category: "sales", location: "Boston, MA", country_code: "US", country: "US" });

let GET: (r: Request) => Promise<Response>;
const call = async (qs = "", token: string | null = "tok-free") => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=50${qs}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json() };
};
const ids = (body: any) => body.jobs.map((j: any) => j.id);

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.jobQueries = 0;
  state.failJobsQueryNo = 0;
  state.hangJobsQueryNo = 0;
  state.slowJobsQueryNo = 0;
  state.slowMs = 0;
  delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
  const jobs = [KNOWN, UNKNOWN, GEO, OCC, OCC_US];
  state.tables = {
    jobs, jobs_public: jobs, subscriptions: [],
    user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }],
  };
});
afterEach(() => { process.env.TIER_CONTINUATION_ENABLED = "false"; });

describe("ladder off: an explicit false only", () => {
  it("false, 0, off and no serve the strict pool only, one pool query, no field beyond the paging contract", async () => {
    for (const v of ["false", "0", "off", "no"]) {
      process.env.TIER_CONTINUATION_ENABLED = v;
      state.jobQueries = 0;
      const { status, body } = await call();
      expect(status).toBe(200);
      expect(ids(body).sort()).toEqual(["t0-known", "t0-unknown"]);
      expect(body.totalCount).toBeNull(); // FEED_NO_COUNT: rows below carry the claim, no total is reported
      expect(state.jobQueries).toBe(1);
      // The paging contract (QA live, 11 Dec): hasNextPage is present and boolean on every path, so the feed page can
      // read it as evidence instead of getting undefined. Nothing else is added when the flag is off.
      // referenceInstant joined the payload with #2126 (row 43 card-vs-detail); it is a per-response clock, not a paging field.
      // appliedEligibility (#2181) is the eligibility filter's own report, present because this reader has a country;
      // it is not a ladder field. Everything the ladder could add is still absent.
      expect(Object.keys(body)).toEqual(["jobs", "totalCount", "hasNextPage", "personalized", "isPro", "appliedEligibility", "page", "pageSize", "referenceInstant"]);
      expect(typeof body.hasNextPage).toBe("boolean");
      for (const j of body.jobs) expect(j).not.toHaveProperty("tierProvenance");
    }
  });
});

describe("ladder on without an env var", () => {
  // Owner, 13 Dec: it ships with the deploy, so an unset or unrecognised value is ON. Only an explicit false turns
  // it off (src/lib/flags/flags.ts, rule off_by_explicit_false).
  it("unset, empty or an unrecognised value still runs the ladder", async () => {
    // The flag's semantics, proven by execution rather than by a widening row: the category is no longer a rung, so
    // this fixture has nothing left to widen into. What still has to be true is that the ladder RAN - it is not
    // skipped, and no row can claim a category relaxation it should not have.
    for (const v of [undefined, "", "1", "TRUE", "yes"]) {
      if (v === undefined) delete process.env.TIER_CONTINUATION_ENABLED; else process.env.TIER_CONTINUATION_ENABLED = v;
      state.jobQueries = 0;
      const { body } = await call();
      expect(state.jobQueries).toBeGreaterThan(1);
      for (const j of body.jobs) expect(j.tierProvenance?.relaxations ?? []).not.toContain("role");
    }
  });
});

// Owner, 13 Dec: he photographed three cards under a saved Full-time filter on the match sort, signed in with a
// resume. The cache was ruled out, the flag was measured ON for guests, and what was left was this guard: the ladder
// was skipped outright when the strict pool took longer than STRICT_SLOW_MS. A slow pool that came back short is the
// case that most needs the ladder, so latency now buys a smaller tier budget instead of no tiers.
describe("a slow strict pool still continues", () => {
  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    // Budget 4000 -> reserve 1333 -> tier budget 2667 -> the slow threshold is 1333ms. The strict pool sleeps 1500ms,
    // so it is slow by the route's own arithmetic and still leaves ~1167ms for rungs.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "4000";
    state.slowJobsQueryNo = 1;
    state.slowMs = 1500;
  });
  afterEach(() => { delete process.env.RECOMMENDED_QUERY_BUDGET_MS; });

  it("continues from a short, slow strict pool instead of ending the page", async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    // The strict rows are kept, not discarded to save time...
    expect(ids(body)).toEqual(expect.arrayContaining(["t0-known", "t0-unknown"]));
    // ...and the ladder still runs. On this fixture it has nothing left to widen into, because the only off-category
    // row used to arrive through the category rung and that rung is gone. The point of the case is unchanged: a slow
    // pool must not cancel the ladder, it shortens its budget.
    expect(state.jobQueries).toBeGreaterThan(1);
    for (const j of body.jobs) expect(j.tierProvenance?.relaxations ?? []).not.toContain("role");
    // Which path produced the short page: the strict pool hit its own cap, so the answer says so. The point is that
    // "degraded" and "still filling the page" are not opposites - it is degraded AND continued.
    expect(body.degraded).toBe("pool-timeout");
  });
});

describe("flag on", () => {
  beforeEach(() => { process.env.TIER_CONTINUATION_ENABLED = "true"; });

  it("continues past the exhausted strict pool without widening the category, one filter at a time, with provenance", async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    // One strict pool read, then the strict continuation that proves those filters are finished (owner 14 Dec:
    // the pool is a cap, not an ending), then +other_countries (worldwide remote only: the on-site US rows stay
    // out), then the terminal continuation that keeps the list going instead of ending (owner 13 Dec). No +role read
    // here: this request sets no category filter, and a rung never relaxes something the reader did not ask for.
    expect(state.jobQueries).toBe(4);
    const prov = body.jobs.map((j: any) => [j.id, j.tierProvenance.tier, j.tierProvenance.relaxations]);
    expect(prov.slice(0, 2).map((p: any) => p[1])).toEqual([0, 0]);
    expect(ids(body)).not.toContain("t2-in-sales");
    // Owner 9 Dec: the other-countries tier is worldwide/open remote only - an on-site US row never widens in.
    expect(ids(body)).not.toContain("t1-us-frontend");
    expect(ids(body)).not.toContain("t2-us-sales");
    expect(body.totalCount).toBeNull(); // FEED_NO_COUNT: rows carry the claim
  });

  it("explicit filter-bar country relaxes only at the last tier: other countries, worldwide remote only (owner 9 Dec)", async () => {
    const WW = job("t7-ww-frontend", { title: "Frontend Developer", location: "Remote", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", country_code: "US", country: "US" });
    const ONSITE = job("t7-onsite-frontend", { title: "Frontend Developer", location: "London, UK", country_code: "GB", country: "GB" });
    state.tables.jobs = [...state.tables.jobs, WW, ONSITE];
    state.tables.jobs_public = state.tables.jobs;
    const { body } = await call("&country_code=IN");
    // Country still opens last, and only to worldwide/open-remote rows. t2-in-sales does not arrive because this
    // request sets no category filter, so there is no role rung to step - not because the category cannot open.
    expect(body.jobs.map((j: any) => [j.id, j.tierProvenance.relaxations])).toEqual(
      expect.arrayContaining([["t7-ww-frontend", ["other_countries"]]]),
    );
    expect(ids(body)).not.toContain("t2-in-sales");
    expect(ids(body)).not.toContain("t7-onsite-frontend");
    expect(ids(body)).not.toContain("t1-us-frontend");
    expect(ids(body)).not.toContain("t2-us-sales");
  });

  it("paging spans tiers with no duplicates or gaps", async () => {
    const all = ids((await call()).body);
    const pages: string[] = [];
    for (let p = 1; p <= 3; p++) pages.push(...ids((await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=2&page=${p}`, { headers: { Authorization: "Bearer tok-free" } })).then((r) => r.json()))));
    expect(pages).toEqual(all);
  });

  it("a rung that never settles still serves the strict page, inside its own cap", async () => {
    // Owner, 13 Dec: a widened row is a bonus, never a reason to lose the rows already in hand. Before the per-rung
    // cap this spent the whole tier budget and the request answered at its deadline with no rows.
    // Budget 6000, not 2000: at 2000 the tier budget (1334ms) sat inside this case's own 3000ms bound, so the
    // case passed with the cap mutated out. The fixture must be able to fail.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "6000";
    state.hangJobsQueryNo = 3; // the first rung query (1: strict pool, 2: strict continuation)
    const started = Date.now();
    const { status, body } = await call();
    const elapsed = Date.now() - started;
    delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    expect(status).toBe(200);
    // The strict rows are on the page whatever the rung did.
    expect(ids(body).slice(0, 2).sort()).toEqual(["t0-known", "t0-unknown"]);
    expect(elapsed).toBeLessThan(3000);
  });

  it("a failed widened-tier query serves the strict pool instead of failing", async () => {
    state.failJobsQueryNo = 3; // the first rung query (1: strict pool, 2: strict continuation)
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(ids(body).sort()).toEqual(["t0-known", "t0-unknown"]);
    for (const j of body.jobs) expect(j.tierProvenance).toEqual({ tier: 0, relaxations: [] });
  });
});

describe("settled 14 Dec: the category opens last but one, and only after everything softer", () => {
  it("category + job type: the job type opens first, then the category, and the off-category row arrives last", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const strict = job("o0-full", { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN" });
    const partTime = job("o1-part", { title: "Frontend Developer", location: "Pune, India", country_code: "IN", country: "IN", job_type: "part-time" });
    const sales = job("o2-sales", { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN" });
    state.tables.jobs = [strict, partTime, sales];
    state.tables.jobs_public = state.tables.jobs;
    const { body } = await call("&category=engineering&jobType=full-time&country_code=IN");
    // The screenshot defect was the category being the FIRST rung on 11 Dec, so Sales arrived at row seven. Settled
    // 14 Dec: the category is a rung again, but second to last. The job type gives way first, the category only after
    // it, and the off-category row arrives at that rung carrying both relaxations - so it can never appear as if it
    // were a match for the category the reader picked.
    expect(body.jobs.map((j: any) => [j.id, j.tierProvenance.relaxations])).toEqual([
      ["o0-full", []],
      ["o1-part", ["job_type"]],
      // The tier contract's key for a category relaxation is `role`, and each tier's rows name their own rung.
      ["o2-sales", ["role"]],
    ]);
    expect(body.relaxed).toEqual({ rungs: ["job_type", "role"], labels: ["Job type", "Category"] });
  });

  it("a category chip with nothing softer keeps its own rows first, then widens once, labelled", async () => {
    // This reader has a category chip and nothing else, so the category is the only rung. Its own rows come first and
    // the off-category row arrives only after they run out, at its own rung, carrying the relaxation. That is the
    // difference from 11 Dec, when the category was the first rung and engineering jobs answered a Design search from
    // row seven: the order is now last, and the row says why it is there.
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const strict = job("g0-eng", { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN" });
    const offCategory = job("g1-sales", { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN" });
    state.tables.jobs = [strict, offCategory];
    state.tables.jobs_public = state.tables.jobs;
    const { status, body } = await call("&category=engineering", "tok-user-no-answers");
    expect(status).toBe(200);
    expect(ids(body)).toEqual(["g0-eng", "g1-sales"]);
    expect(body.jobs.map((j: any) => j.tierProvenance)).toEqual([
      { tier: 0, relaxations: [] },
      { tier: 1, relaxations: ["role"] },
    ]);
    expect(body.relaxed).toEqual({ rungs: ["role"], labels: ["Category"] });
  });

  it("his own set's shape - marketing + IN + full-time: one batch per rung, named, and country only after category", async () => {
    // The filter set from the owner's own screenshot (Marketing & Growth, India, full-time), rebuilt from fixtures so
    // the batch order is visible without the database. Each row is the first of its batch and carries the rung that
    // let it in: strict first, then job type, then category, then country. If the country ever came before the
    // category, this order changes and the test fails.
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const strict = job("h0-strict", { title: "Growth Marketer", category: "marketing", location: "Pune, India", country_code: "IN", country: "IN", job_type: "full-time" });
    const otherType = job("h1-part", { title: "Growth Marketer", category: "marketing", location: "Pune, India", country_code: "IN", country: "IN", job_type: "part-time" });
    const offCategory = job("h2-sales", { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN", job_type: "full-time" });
    const outOfCountry = job("h3-ww", { title: "Growth Marketer", category: "marketing", location: "Remote", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", country_code: "US", country: "US", job_type: "full-time" });
    state.tables.jobs = [strict, otherType, offCategory, outOfCountry];
    state.tables.jobs_public = state.tables.jobs;
    const { status, body } = await call("&category=marketing&country_code=IN&jobType=full-time");
    expect(status).toBe(200);
    // The rows are served in score order, not in batch order (owner, 13 Dec: every row shows its number and the page
    // is ordered by it), so the batch a row came from is read from its tier, and the batch ORDER is read from the
    // plan. That is the property that matters: the country's tier number is higher than the category's, so the
    // country could not have given way before the category did.
    const tierOf = (id: string) => body.jobs.find((j: any) => j.id === id).tierProvenance;
    expect(tierOf("h0-strict")).toEqual({ tier: 0, relaxations: [] });
    expect(tierOf("h1-part")).toEqual({ tier: 1, relaxations: ["job_type"] });
    expect(tierOf("h2-sales")).toEqual({ tier: 2, relaxations: ["role"] });
    expect(tierOf("h3-ww")).toEqual({ tier: 3, relaxations: ["other_countries"] });
    expect(tierOf("h2-sales").tier).toBeLessThan(tierOf("h3-ww").tier);
    // The declared order, which is the batch order: job type, then the category, then the country.
    expect(body.relaxed).toEqual({ rungs: ["job_type", "role", "other_countries"], labels: ["Job type", "Category", "Country"] });
  });

  it("ladder off: the same request is the strict page only, and no row claims a relaxation", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "false";
    const strict = job("o0-full", { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN" });
    const sales = job("o2-sales", { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN" });
    state.tables.jobs = [strict, sales];
    state.tables.jobs_public = state.tables.jobs;
    const { body } = await call("&category=engineering&jobType=full-time&country_code=IN");
    expect(body.jobs.map((j: any) => j.id)).toEqual(["o0-full"]);
    expect(body.relaxed).toBeUndefined();
  });
});

describe("row 50: unknown requirements pass unchanged", () => {
  it("the unknown twin is shown with the same score and treatment as the known twin, and no label", async () => {
    for (const flag of ["false", "true"]) {
      process.env.TIER_CONTINUATION_ENABLED = flag ?? "false";
      const { body } = await call();
      const known = body.jobs.find((j: any) => j.id === "t0-known");
      const unknown = body.jobs.find((j: any) => j.id === "t0-unknown");
      expect(unknown).toBeTruthy();
      expect(unknown.matchScore).toBe(known.matchScore);
      // Same tie: ids order (id desc tie-break) puts "t0-unknown" before "t0-known".
      expect(ids(body).indexOf("t0-unknown")).toBeLessThan(ids(body).indexOf("t0-known"));
      // No extra key on the unknown twin (it may have fewer: the formatter omits undefined remoteScope etc.).
      expect(Object.keys(unknown).filter((k) => !(k in known))).toEqual([]);
      expect(JSON.stringify(unknown)).not.toMatch(/eligib.*unknown|unknown.*(requirement|eligib)|penalt|demot|down.?rank/i);
    }
  });
});

describe("no end-of-results message and no score changes", () => {
  const END = /end.?of.?results|no more (results|jobs)|endMessage|end_message|isEnd|reachedEnd|exhausted/i;
  it("no response shape carries an end message or flag", async () => {
    for (const flag of ["false", "true"]) {
      process.env.TIER_CONTINUATION_ENABLED = flag ?? "false";
      for (const qs of ["", "&page=9", "&country_code=IN"]) {
        const { body } = await call(qs);
        expect(JSON.stringify(body)).not.toMatch(END);
      }
    }
  });
  it("scores and revisions of identical jobs are identical with the flag on and off", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "false";
    const off = (await call()).body.jobs;
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const on = (await call()).body.jobs;
    for (const j of off) {
      const twin = on.find((x: any) => x.id === j.id);
      expect([twin.matchScore, twin.scoreRevision]).toEqual([j.matchScore, j.scoreRevision]);
      const { tierProvenance: _p, ...rest } = twin;
      expect(rest).toEqual(j);
    }
  });
});

// Owner, 14 Dec: "ek engineering catagory ke jobs jab tak khatam nhi hota he tab tak dikhate raho filters halki halki
// loose karte hue". Measured on the deployed build (0cc2834) with category=engineering: pages 1-40 were engineering,
// page 41 was sales and marketing with rung "role", and the pool's own oldest row was 11 Dec - engineering posted
// before that had never been asked for. The pool is a cap (RECOMMENDED_POOL_SIZE newest matching rows), so running
// out of pool is not the same as running out of jobs, and the ladder may only relax on the second.
describe("owner 14 Dec: the strict filters are finished before anything relaxes", () => {
  // 1,030 strict engineering rows, so the pool (newest 1,000) leaves a segment behind it: page 41 needs 25 rows from
  // that segment, page 42 needs only the 5 that are left there.
  const postedAt = (i: number) => new Date(base - i * 60_000).toISOString();
  const corpus = Array.from({ length: 1030 }, (_, i) =>
    job(`e${String(i).padStart(4, "0")}`, { title: `Backend Engineer ${i}`, posted_at: postedAt(i), created_at: postedAt(i) }),
  );
  // 60 rows of another category, older than every engineering row: what the ladder may widen to once the engineering
  // corpus is genuinely finished, and nothing before that.
  const otherCategory = Array.from({ length: 60 }, (_, i) =>
    job(`s${String(i).padStart(4, "0")}`, { title: `Account Executive ${i}`, category: "sales", posted_at: postedAt(1030 + i), created_at: postedAt(1030 + i) }),
  );
  const deep = async (page: number) => {
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=${page}&category=engineering`, {
      headers: { Authorization: "Bearer tok-user-no-answers" },
    }));
    return { status: res.status, body: await res.json() };
  };
  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    state.tables.jobs = [...corpus, ...otherCategory];
    state.tables.jobs_public = state.tables.jobs;
  });

  it("a page past the pool is engineering rows read by keyset, not other categories", async () => {
    const { status, body } = await deep(41);
    expect(status).toBe(200);
    expect(body.jobs).toHaveLength(25);
    // The failure this pins: every row is the category the reader set, so nothing needed relaxing and nothing is
    // marked as relaxed.
    expect(new Set(body.jobs.map((j: any) => j.category))).toEqual(new Set(["engineering"]));
    for (const j of body.jobs) expect(j).not.toHaveProperty("tierProvenance");
    expect(body.relaxed).toBeUndefined();
    // Exactly two reads: the capped pool, then one strict continuation. No rung was asked.
    expect(state.jobQueries).toBe(2);
    // The rows are the ones just past the pool, in the query's own order - no re-read of the pool and no gap.
    expect(ids(body)).toEqual(corpus.slice(1000, 1025).map((j) => j.id));
  });

});

// Owner, 14 Dec, after the live capture: the signed-in feed stopped at ~100 cards because pages 3..7 of a personalized
// request were the SAME window while hasNextPage stayed true. The composed list is rebuilt per request, so a page
// number is not an anchor in it; the cursor the client already sends and stores is. Measured live on 2ed60974 with his
// saved roles: page 3, 4, 5, 6 and 7 all returned 9a49fb63..46e1b1fa, and page 3 started on the same row page 2 ended
// with when the page size was 20 - an off-by-one on a slice boundary of a list that was rebuilt from scratch.
describe("owner 14 Dec: the client's cursor is the anchor, not the page number", () => {
  const rowAt = (i: number) => new Date(base - i * 60_000).toISOString();
  const corpus = Array.from({ length: 60 }, (_, i) =>
    // Real uuid shape: the cursor parser validates the id, and a fixture id it rejects would test the parser.
    job(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: rowAt(i), created_at: rowAt(i) }),
  );
  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    state.tables.jobs = corpus;
    state.tables.jobs_public = corpus;
  });

  // Owner 14 Dec, his words: "Wo niche nhi jaa rha he". Measured signed in on marketing + IN + full-time: page 1 served
  // 25, page 2 served 22 and answered hasNextPage false with no cursor, while the same position on the offset path
  // served a full 25 and kept going. A short cursor page was being read as the end of the feed.
  it("a short cursor page carries on in the terminal state instead of ending the feed", async () => {
    const strict = Array.from({ length: 35 }, (_, i) =>
      job(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: rowAt(i), created_at: rowAt(i) }),
    );
    const other = Array.from({ length: 20 }, (_, i) =>
      job(`00000000-0000-4000-9000-${String(i).padStart(12, "0")}`, { title: "Sales Manager", category: "sales", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: rowAt(i + 40), created_at: rowAt(i + 40) }),
    );
    state.tables.jobs = [...strict, ...other];
    state.tables.jobs_public = [...strict, ...other];

    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    expect(firstBody.jobs).toHaveLength(25);
    const cursor = firstBody.nextCursor as string;
    expect(cursor).toBeTruthy();

    const second = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=2&cursor=${encodeURIComponent(cursor)}&category=engineering`, { headers: { Authorization: "Bearer tok-free" } }));
    const secondBody = await second.json();
    // The strict filters have 10 rows left below the anchor; the page continues past them rather than ending at ten.
    expect(secondBody.jobs.length).toBe(25);
    expect(secondBody.hasNextPage).toBe(true);
    expect(secondBody.nextCursor).toBeTruthy();
    // The rows past the strict ones are marked with what gave way, never served as strict matches - and the settled
    // ladder is the only vocabulary used: work model is never named, because it stopped being a rung (owner, 13 Dec).
    const relaxedHeader = second.headers.get("x-cm-relaxed") || "";
    expect(relaxedHeader).toBeTruthy();
    expect(relaxedHeader).not.toContain("work_model");
    // And nothing already served comes back.
    const served = new Set(firstBody.jobs.map((j: any) => j.id));
    expect(secondBody.jobs.some((j: any) => served.has(j.id))).toBe(false);
  });

  it("a genuinely exhausted set still reports the end", async () => {
    const small = Array.from({ length: 30 }, (_, i) =>
      job(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: rowAt(i), created_at: rowAt(i) }),
    );
    state.tables.jobs = small;
    state.tables.jobs_public = small;
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    const cursor = firstBody.nextCursor as string;
    const second = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=2&cursor=${encodeURIComponent(cursor)}&category=engineering`, { headers: { Authorization: "Bearer tok-free" } }));
    const secondBody = await second.json();
    // Five rows left, nothing behind them: the feed ends honestly rather than promising a page that does not exist.
    expect(secondBody.jobs).toHaveLength(5);
    expect(secondBody.hasNextPage).toBe(false);
    expect(secondBody.nextCursor).toBeFalsy();
  });

  it("a page sent with a cursor starts below that cursor, whatever page number it carries", async () => {
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    expect(firstBody.jobs.map((j: any) => j.id)).toEqual(corpus.slice(0, 25).map((j) => j.id));
    const cursor = firstBody.nextCursor as string;
    expect(cursor).toBeTruthy();

    // Page 5 with page 1's cursor: the anchor decides, so this is rows 25..49 - not the empty window page 5 would be.
    const next = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=5&cursor=${encodeURIComponent(cursor)}&category=engineering`, { headers: { Authorization: "Bearer tok-free" } }));
    const nextBody = await next.json();
    expect(nextBody.jobs.map((j: any) => j.id)).toEqual(corpus.slice(25, 50).map((j) => j.id));
    // Exactly one page, not the page-number window with these rows appended to it: a cursor page is the keyset read.
    expect(nextBody.jobs).toHaveLength(25);
    // Nothing the reader has already been shown comes back, and the new cursor is the last row served.
    expect(nextBody.nextCursor).not.toBe(cursor);

    // And the page number a real client sends alongside the cursor must not add a second window: page 2 with page 1's
    // cursor is rows 25..49 once, not those rows plus the page-number slice. Measured live on 54c5f138 as 50 rows per
    // cursor page, every one of them starting at the same row.
    const second = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=2&cursor=${encodeURIComponent(cursor)}&category=engineering`, { headers: { Authorization: "Bearer tok-free" } }));
    const secondBody = await second.json();
    expect(secondBody.jobs).toHaveLength(25);
    expect(secondBody.jobs.map((j: any) => j.id)).toEqual(corpus.slice(25, 50).map((j) => j.id));
  });
});

// Owner, 14 Dec: the feed must not end, and it must not repeat either. When the reader's filters are genuinely
// finished, the list continues in its terminal state - every filter dropped except the salary floor - read by the same
// keyset anchor, so the walk never returns to a window it already served and never stops while the corpus has rows.
describe("owner 14 Dec: the terminal state is read by the cursor too, so the list neither ends nor repeats", () => {
  const rowAt = (i: number) => new Date(base - i * 60_000).toISOString();
  const uuid = (i: number) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
  const strictRows = Array.from({ length: 30 }, (_, i) =>
    job(uuid(i), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: rowAt(i), created_at: rowAt(i) }),
  );
  const otherCategory = Array.from({ length: 30 }, (_, i) =>
    job(uuid(100 + i), { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN", posted_at: rowAt(100 + i), created_at: rowAt(100 + i) }),
  );
  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    state.tables.jobs = [...strictRows, ...otherCategory];
    state.tables.jobs_public = state.tables.jobs;
  });

  it("a cursor at the end of the strict rows continues into the terminal state, marked, and does not repeat", async () => {
    const lastStrict = encodeURIComponent(`t1|${rowAt(29)}|${uuid(29)}`);
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=9&cursor=${lastStrict}&category=engineering`, { headers: { Authorization: "Bearer tok-free" } }));
    const body = await res.json();
    expect(res.status).toBe(200);
    // Rows from the other category, which the ladder had to widen to, and nothing the reader already had.
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.jobs.map((j: any) => j.id)).toEqual(otherCategory.slice(0, body.jobs.length).map((j) => j.id));
    for (const j of body.jobs) {
      expect(j.tierProvenance.relaxations).toContain("role");
      expect(j.tierProvenance.tier).toBeGreaterThan(0);
    }
    expect(body.relaxed?.rungs).toContain("role");
    // A fresh anchor, so the next request walks forward instead of re-reading this window.
    expect(body.nextCursor).toBeTruthy();
    expect(body.nextCursor).not.toBe(decodeURIComponent(lastStrict));
  });
});

// Owner, 14 Dec: a fallback that carries rows used to render as if it were the normal list - isDegraded was only set
// when the fallback came back empty, so the client could not see it, and the page showed a banner about it. The
// decision: no banner, and the rows themselves carry the marking the card already renders for a widened row.
describe("owner 14 Dec: a degraded answer marks what it served, and says so without a banner", () => {
  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "false";
    // Budget 2000 -> reserve 666 -> strict pool budget 1334ms. A 1600ms pool times out and the plain pool answers.
    // Budget 4000 -> the strict pool stops waiting at STRICT_SLOW_MS (2000ms). A pool that never settles is the
    // timeout path, and the plain pool that answers it carries rows - the shape that used to render as a normal list.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "4000";
    state.hangJobsQueryNo = 1;
  });
  afterEach(() => { delete process.env.RECOMMENDED_QUERY_BUDGET_MS; });

  it("every row a fallback served carries the slow-search marking, and the response names it", async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.degraded).toBeTruthy();
    expect(body.jobs.length).toBeGreaterThan(0);
    for (const j of body.jobs) {
      expect(j.tierProvenance).toBeTruthy();
      expect(j.tierProvenance.relaxations).toContain("slow_search");
    }
    expect(body.relaxed?.rungs).toContain("slow_search");
  });
});

// Owner, 14 Dec, measured live on c2bfa846 (signed in as Pro, marketing + IN + full-time): page 3 served 20 strict rows,
// the terminal read that would have filled the last 5 did not answer, and the response answered hasNextPage false with no
// cursor. The feed ended at 70 while every rung below job_type was still unread - the reader was told the list was over
// because a read ran out of budget, not because the rows were finished. A read that could not run is not evidence.
describe("owner 14 Dec: a terminal read that could not run is not the end of the list", () => {
  const rowAt = (i: number) => new Date(base - i * 60_000).toISOString();
  const strictRows = Array.from({ length: 35 }, (_, i) =>
    job(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: rowAt(i), created_at: rowAt(i) }),
  );
  const other = Array.from({ length: 20 }, (_, i) =>
    job(`00000000-0000-4000-9000-${String(i).padStart(12, "0")}`, { title: "Sales Manager", category: "sales", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: rowAt(i + 40), created_at: rowAt(i + 40) }),
  );
  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    ladderTail.fail = false;
    state.tables.jobs = [...strictRows, ...other];
    state.tables.jobs_public = state.tables.jobs;
  });
  afterEach(() => { ladderTail.fail = false; });

  it("keeps the rows in hand, stays open, and anchors below the last row served", async () => {
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    const cursor = firstBody.nextCursor as string;
    expect(cursor).toBeTruthy();

    // The strict filters have 10 rows left below the anchor; the terminal read that would fill the other 15 cannot run.
    ladderTail.fail = true;
    const second = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=2&cursor=${encodeURIComponent(cursor)}&category=engineering`, { headers: { Authorization: "Bearer tok-free" } }));
    const secondBody = await second.json();
    expect(second.status).toBe(200);
    expect(secondBody.jobs).toHaveLength(10);
    // The feed is not over: a read that did not answer says nothing about what is below it.
    expect(secondBody.hasNextPage).toBe(true);
    // And the next request asks from the last row actually served, so nothing comes back twice.
    expect(secondBody.nextCursor).toBeTruthy();
    expect(secondBody.nextCursor).not.toBe(cursor);
    const served = new Set(firstBody.jobs.map((j: any) => j.id));
    expect(secondBody.jobs.some((j: any) => served.has(j.id))).toBe(false);
  });
});
