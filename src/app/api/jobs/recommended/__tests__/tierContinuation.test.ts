// Row 71 tier continuation in /api/jobs/recommended, behind TIER_CONTINUATION_ENABLED (ships on; an explicit
// false turns it off). Owner, 13 Dec: the rung order is src/lib/jobs/relaxationLadder.ts, category second to last.
// Mocked Supabase only (same evaluation approach as route.test.ts); never a real database.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, afterAll } from "vitest";
import { matchesPostgrestOr, evalPostgrestNode } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { encodeFeedTailCursor, parseFeedTailCursor } from "@/lib/pagination/feedTailCursor";
import { signFeedTailCursor } from "@/lib/pagination/feedTailCursorSigning";
import { isCompanyMarkRead as isCompanyMark } from "./jobsReadLabel";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>, jobQueries: 0, poolQueries: 0, failJobsQueryNo: 0, hangJobsQueryNo: 0,
  // A jobs read that answers late, so the route's own "is the strict pool slow" arithmetic can be exercised.
  slowJobsQueryNo: 0, slowMs: 0, failJobsFrom: 0, failLeanTextRead: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    // The open rows' own read of their company marks is not a pool query (owner, 16 Dec). It counts in jobQueries, which
    // the failure-injection indices use, and not in poolQueries, which is what still fails on a second real pool read.
    // Recognised by its select list, not by the builder method: since 19 Dec it is an `.in("id", [...])` read, and the
    // method is now the same one the page's by-id read uses.
    let isCompanyMarkRead = false;
    let isLeanTextRead = false;
    const run = () => {
      if (table.startsWith("jobs")) {
        if (state.failLeanTextRead && isLeanTextRead) return { data: null, error: { message: "injected lean text read failure", code: "57014" } };
        state.jobQueries += 1;
        if (!isCompanyMarkRead) state.poolQueries += 1;
        if (state.failJobsQueryNo === state.jobQueries) return { data: null, error: { message: "injected tier failure" } };
        // Every read from here on fails. Owner, 17 Dec: a case about "the read that fills this page did not answer" should
        // not encode WHICH read that is - the rung read gained a retry, which shifted the count, and the case then passed
        // without exercising what it named.
        if (state.failJobsFrom > 0 && state.jobQueries >= state.failJobsFrom) return { data: null, error: { message: "injected read failure" } };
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
        if (prop === "select") return (cols: string) => (
          (isCompanyMarkRead = isCompanyMarkRead || isCompanyMark(cols)),
          (isLeanTextRead = isLeanTextRead || cols.trim() === "id, description"),
          b
        );
        if (prop === "eq") return (c: string, v: unknown) => ((isCompanyMarkRead = isCompanyMarkRead || c === "id"), preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        // Owner, 16 Dec: a relaxed rung's read carries the complement of its strict dimension (`.or(<negated tree>)` and,
        // for a single leaf, `.not(col, op, value)`). Without these the fake would silently ignore the exclusion and a
        // rung that repeats a strict row would still look green. SQL three-valued logic: NOT NULL is NULL, so a leaf
        // that evaluates to null excludes the row exactly as a true one does.
        if (prop === "not") return (c: string, op: string, v: unknown) => (preds.push((r) => evalPostgrestNode(`${c}.${op}.${v}`, r) === false), b);
        // The date window is a comparison, not a clause: without these the fake ignores `posted_at >= cutoff` and a
        // rung that is supposed to exclude the window it just served cannot be told apart from one that repeats it.
        if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "gt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] > v), b);
        if (prop === "lt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] < v), b);
        if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "is") return (c: string, v: any) => (preds.push((r) => (v === "null" ? r[c] == null : String(r[c]) === String(v))), b);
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
const ladderTail = vi.hoisted(() => ({ fail: false, failOnce: false, calls: 0 }));
vi.mock("@/lib/jobs/ladderTailRead", () => ({
  readLadderTail: async (run: () => Promise<any>) => {
    ladderTail.calls += 1;
    if (ladderTail.fail) throw new Error("injected: the terminal read did not answer");
    // Fail exactly one attempt: what a retry has to survive.
    if (ladderTail.failOnce) { ladderTail.failOnce = false; throw new Error("injected: the first attempt did not answer"); }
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
// The cursor parser validates the row id, so a walk fixture needs real uuid ids or the cursor comes back unreadable and
// every request after the first is page one again (which is exactly how a repeat looks in a test).
const UID = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
// Owner, 15 Dec: the ladder steps one rung per batch, so a test about the ladder is a test about a walk. Each entry is
// one request: the rows it served, the rung its cursor hands on, and what it promised.
const walkBatches = async (qs = "", opts: { pageSize?: number; max?: number; token?: string } = {}) => {
  const pageSize = opts.pageSize ?? 50;
  const token = opts.token ?? "tok-free";
  const out: Array<{ ids: string[]; relaxations: any[]; rung: string | null; hasNextPage: boolean }> = [];
  let cursor: string | null = null;
  for (let i = 0; i < (opts.max ?? 8); i++) {
    const url = `http://localhost/api/jobs/recommended?pageSize=${pageSize}&page=1${qs}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await GET(new Request(url, { headers: { Authorization: `Bearer ${token}` } }));
    const body = await res.json();
    out.push({
      ids: body.jobs.map((j: any) => j.id),
      relaxations: body.jobs.map((j: any) => j.tierProvenance?.relaxations ?? []),
      rung: body.nextCursor ? (parseFeedTailCursor(body.nextCursor)?.rung ?? null) : null,
      hasNextPage: Boolean(body.hasNextPage),
    });
    if (!body.nextCursor) break;
    cursor = body.nextCursor;
  }
  return out;
};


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
  state.poolQueries = 0;
  state.failJobsQueryNo = 0;
  state.hangJobsQueryNo = 0;
  state.slowJobsQueryNo = 0;
  state.slowMs = 0;
  state.failJobsFrom = 0;
  state.failLeanTextRead = false;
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
    state.poolQueries = 0;
      const { status, body } = await call();
      expect(status).toBe(200);
      expect(ids(body).sort()).toEqual(["t0-known", "t0-unknown"]);
      expect(body.totalCount).toBeNull(); // FEED_NO_COUNT: rows below carry the claim, no total is reported
      // One pool query plus the open card's by-id read; poolQueries is the count that still catches a second pool read.
      expect(state.jobQueries).toBe(2);
      expect(state.poolQueries, "exactly one pool query").toBe(1);
      // The paging contract (QA live, 11 Dec): hasNextPage is present and boolean on every path, so the feed page can
      // read it as evidence instead of getting undefined. Nothing else is added when the flag is off.
      // referenceInstant joined the payload with #2126 (row 43 card-vs-detail); it is a per-response clock, not a paging field.
      // appliedEligibility (#2181) is the eligibility filter's own report, present because this reader has a country;
      // it is not a ladder field. Everything the ladder could add is still absent.
      // `order` is the answer's own contract field (22 Dec), not a ladder field: it is present on every answer, flag or no
      // flag, so the ladder being off must not remove it - and nothing else may join it.
      expect(Object.keys(body)).toEqual(["jobs", "order", "totalCount", "hasNextPage", "personalized", "isPro", "appliedEligibility", "page", "pageSize", "referenceInstant"]);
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
    state.poolQueries = 0;
      const { body } = await call();
      expect(state.jobQueries).toBeGreaterThan(1);
      for (const j of body.jobs) expect(j.tierProvenance?.relaxations ?? []).not.toContain("category");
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
    // Budget 4000 -> reserve 1333 -> tier budget 2667. The cap is pinned at 400 here (21 Dec): it is derived from the
    // tier budget now, so on this budget it lands at 1,867ms, above the 1,500ms pool below - and a pool that never
    // reaches its cap is not slow, so the cell would stop testing the capped path it exists for. Pinned, the strict
    // pool sleeps past its cap and the answer is still degraded AND continued, which is the case this describe owns.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "4000";
    process.env.RECOMMENDED_STRICT_CAP_MS = "400";
    state.slowJobsQueryNo = 1;
    state.slowMs = 1500;
  });
  afterEach(() => { delete process.env.RECOMMENDED_QUERY_BUDGET_MS; delete process.env.RECOMMENDED_STRICT_CAP_MS; });

  it("continues from a short, slow strict pool instead of ending the page", async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    // The strict rows are kept, not discarded to save time...
    expect(ids(body)).toEqual(expect.arrayContaining(["t0-known", "t0-unknown"]));
    // ...and the ladder still runs. On this fixture it has nothing left to widen into, because the only off-category
    // row used to arrive through the category rung and that rung is gone. The point of the case is unchanged: a slow
    // pool must not cancel the ladder, it shortens its budget.
    expect(state.jobQueries).toBeGreaterThan(1);
    for (const j of body.jobs) expect(j.tierProvenance?.relaxations ?? []).not.toContain("category");
    // Which path produced the short page: the strict pool hit its own cap, so the answer says so. The point is that
    // "degraded" and "still filling the page" are not opposites - it is degraded AND continued.
    expect(body.degraded).toBe("pool-timeout");
  });

  it("the slow warning carries the strict read's own duration beside the phase's", async () => {
    // The read stops at its 400ms cap, then the fallback takes 700ms: the phase is over 1,000ms and the read is not.
    state.hangJobsQueryNo = 1;
    state.slowJobsQueryNo = 2;
    state.slowMs = 700;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { status } = await call();
      expect(status).toBe(200);
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("Strict pool slow"));
      expect(lines, "the guard still warns, once").toHaveLength(1);
      const field = (name: string) => Number(new RegExp(`"${name}":(\\d+)`).exec(lines[0])?.[1] ?? NaN);
      expect(field("thresholdMs")).toBe(400);
      expect(field("strictMs"), "the phase holds the fallback").toBeGreaterThanOrEqual(1000);
      expect(field("strictReadMs"), "the read stopped at its cap").toBeGreaterThanOrEqual(390);
      expect(field("strictReadMs"), "the read is not the phase").toBeLessThan(700);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the empty-page ladder is suppressed only by a pool timeout", () => {
  // Source pins, and why they are source pins rather than a driven cell: the rung walk lives inside the handler behind
  // the pool, the budget and the degradation machinery, and no fixture in this suite drives that block. What this
  // guards is the shape of the gate itself, because the failure it prevents is silent and severe.
  //
  // 26 Dec 2026: the gate was `!degradedReason`, which was correct while every degraded reason meant a pool timeout.
  // `lean-text-skip` made it wrong: a Pro free-text search that skipped its re-read and composed to zero rows answered
  // a 503 with "jobs are taking too long" instead of walking the ladder - an error page for a reader whose page one was
  // merely empty, which is the one outcome the owner's rule forbids.
  //
  // 28 Dec 2026: the pins cannot tell a working gate from a broken one, and a fixture can drive this block after all. The
  // lean-text-skip cell drives the reason that must walk. The pool-timeout cell drives the one that must not: the 503 is
  // honest there, and a gate that walks for every reason would answer a slow read with rows from a relaxed rung. The pins
  // stay as a cheap alarm on the gate's shape, not as the proof.
  const ROUTE = readFileSync(resolve(__dirname, "../route.ts"), "utf8");
  const start = ROUTE.indexOf("if (\n        !rungWalk &&");
  const gate = ROUTE.slice(start, ROUTE.indexOf("shortPageFill = true;", start));

  it("names the two pool reasons and not the whole degraded set", () => {
    expect(gate).toContain('degradedReason !== "pool-timeout"');
    expect(gate).toContain('degradedReason !== "pool-timeout-fallback"');
    expect(gate).not.toContain("!degradedReason");
  });

  it("and the relaxation it was opened for is still a degraded reason, so the pin is not vacuous", () => {
    // If lean-text-skip ever stops being a degraded reason, this cell's premise is gone and the gate could go back to
    // `!degradedReason` without anyone noticing what it had been protecting.
    expect(ROUTE).toContain('degradedReason = "lean-text-skip"');
  });

  it("walks the ladder instead of returning 503 when strict page one is empty under lean-text-skip", async () => {
    const prevCaches = (globalThis as { caches?: unknown }).caches;
    const prevStep2 = process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
    process.env.TIER_CONTINUATION_ENABLED = "true";
    process.env.RECOMMENDED_LEAN_SCORING_INPUTS = "true";
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    state.failLeanTextRead = true;
    state.tables.candidate_profiles = [{
      user_id: "u1",
      skills: ["React", "TypeScript"],
      headline: "Frontend Developer",
      location: "Bengaluru, India",
      experience_json: [],
      education_json: [],
      confirmed_at: "2026-12-01T00:00:00Z",
    }];
    // Pool cache hit with a row that lacks scoring_inputs (forces the lean text read to fail -> lean-text-skip)
    // and fails the India eligibility filter (so strict page one composes to zero rows).
    (globalThis as { caches?: unknown }).caches = {
      default: {
        match: async (req: Request) =>
          req.url.includes("/__edge-cache/feedpool")
            ? new Response(JSON.stringify([GEO]), { headers: { "Content-Type": "application/json" } })
            : undefined,
        put: async () => {},
      },
    };
    try {
      const res = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=50&jobType=contract", {
        headers: { Authorization: "Bearer tok-free" },
      }));
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(res.headers.get("x-cm-degraded")).toBe("lean-text-skip");
      expect(body.jobs.length).toBeGreaterThan(0);
      expect(ids(body)).toContain("t0-known");
    } finally {
      delete process.env.RECOMMENDED_LEAN_SCORING_INPUTS;
      if (prevStep2 === undefined) delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
      else process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = prevStep2;
      if (prevCaches === undefined) delete (globalThis as { caches?: unknown }).caches;
      else (globalThis as { caches?: unknown }).caches = prevCaches;
    }
  });

  it("answers 503 and does not walk the ladder when strict page one is empty after a pool timeout", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "4000";
    process.env.RECOMMENDED_STRICT_CAP_MS = "400";
    state.hangJobsQueryNo = 1; // the strict read never answers, so the plain pool read stands in for it
    try {
      // No row is a contract role, so the plain pool is empty. The job-type rung has rows: a walk would answer 200.
      const res = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=50&jobType=contract", {
        headers: { Authorization: "Bearer tok-user-no-answers" },
      }));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.jobs).toEqual([]);
      expect(state.jobQueries, "the strict read and its stand-in, and no rung").toBe(2);
      expect(body.degradedReason).toBe("pool-timeout");
      expect(res.headers.get("x-cm-degraded-reason")).toBe("pool-timeout");
    } finally {
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      delete process.env.RECOMMENDED_STRICT_CAP_MS;
    }
  });
});

describe("flag on", () => {
  beforeEach(() => { process.env.TIER_CONTINUATION_ENABLED = "true"; });

  it("the strict page is strict, and the cursor is what carries the ladder past the exhausted pool", async () => {
    // Owner, 15 Dec, via main: one relaxed rung per batch, and the rung lives in the cursor. Page one is the
    // strict pool and nothing else - no rung query runs to fill it - and the cursor it hands back names the rung the
    // next request walks. The cascade this replaces put job type, category and country on one page.
    const qs = "&category=engineering&jobType=full-time&country_code=IN";
    const strictRow = job(UID(1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(base).toISOString(), created_at: new Date(base).toISOString() });
    const partRow = job(UID(2), { title: "Frontend Developer", location: "Pune, India", country_code: "IN", country: "IN", job_type: "part-time", posted_at: new Date(base - 60_000).toISOString(), created_at: new Date(base - 60_000).toISOString() });
    state.tables.jobs = [strictRow, partRow];
    state.tables.jobs_public = state.tables.jobs;
    const { status, body } = await call(qs);
    expect(status).toBe(200);
    expect(ids(body)).toEqual([UID(1)]);
    expect(body.jobs[0].tierProvenance).toEqual({ tier: 0, relaxations: [] });
    expect(body.relaxed).toBeUndefined();
    expect(parseFeedTailCursor(body.nextCursor)?.rung).toBe("job_type");
    expect(body.totalCount).toBeNull(); // FEED_NO_COUNT: rows carry the claim
    // And the batch after it serves the job-type rows, marked, and nothing from a later rung.
    const walk = await walkBatches(qs);
    expect(walk[1].ids).toEqual([UID(2)]);
    expect(walk[1].relaxations).toEqual([["job_type"]]);
  });

  it("explicit filter-bar country relaxes only at the last tier: other countries, worldwide remote only (owner 9 Dec)", async () => {
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const home = job(UID(1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(0), created_at: at(0) });
    const WW = job(UID(2), { title: "Frontend Developer", location: "Remote", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", country_code: "US", country: "US", posted_at: at(1), created_at: at(1) });
    const ONSITE = job(UID(3), { title: "Frontend Developer", location: "London, UK", country_code: "GB", country: "GB", posted_at: at(2), created_at: at(2) });
    state.tables.jobs = [home, WW, ONSITE];
    state.tables.jobs_public = state.tables.jobs;
    // Country is the only rung this reader has, so the walk reaches it in its own batch and only then.
    const walk = await walkBatches("&country_code=IN");
    expect(walk[0].ids).toEqual([UID(1)]);
    expect(walk[0].rung).toBe("other_countries");
    expect(walk[1].ids).toEqual([UID(2)]);
    expect(walk[1].relaxations).toEqual([["other_countries"]]);
    // Worldwide/open remote only: an on-site row never widens in, at any rung (row 71 T7).
    expect(walk.flatMap((b) => b.ids)).not.toContain(UID(3));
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
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const strict = job(UID(1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(0), created_at: at(0) });
    const partTime = job(UID(2), { title: "Frontend Developer", location: "Pune, India", country_code: "IN", country: "IN", job_type: "part-time", posted_at: at(1), created_at: at(1) });
    const sales = job(UID(3), { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN", posted_at: at(2), created_at: at(2) });
    state.tables.jobs = [strict, partTime, sales];
    state.tables.jobs_public = state.tables.jobs;
    // Settled 14 Dec: the category is a rung, but second to last. Owner, 15 Dec: one rung per batch, so the order is
    // read from the walk - the job type gives way first, the category only after it, and the off-category row arrives
    // in its own batch carrying the relaxation, never as if it were a match for the category the reader picked.
    const walk = await walkBatches("&category=engineering&jobType=full-time&country_code=IN");
    expect(walk.map((b) => b.ids)).toEqual([[UID(1)], [UID(2)], [UID(3)]]);
    expect(walk.map((b) => b.relaxations)).toEqual([[[]], [["job_type"]], [["category"]]]);
    expect(walk.map((b) => b.rung)).toEqual(["job_type", "category", null]);
  });

  it("a category chip with nothing softer keeps its own rows first, then widens once, labelled", async () => {
    // This reader has a category chip and nothing else, so the category is the only rung. Its own rows come first and
    // the off-category row arrives only after they run out, in its own batch, carrying the relaxation. That is the
    // difference from 11 Dec, when the category was the first rung and engineering jobs answered a Design search from
    // row seven: the order is now last, and the row says why it is there.
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const strict = job(UID(1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(0), created_at: at(0) });
    const offCategory = job(UID(2), { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN", posted_at: at(1), created_at: at(1) });
    state.tables.jobs = [strict, offCategory];
    state.tables.jobs_public = state.tables.jobs;
    const walk = await walkBatches("&category=engineering", { token: "tok-user-no-answers" });
    expect(walk.map((b) => b.ids)).toEqual([[UID(1)], [UID(2)]]);
    expect(walk[0].relaxations).toEqual([[]]);
    expect(walk[1].relaxations).toEqual([["category"]]);
    expect(walk[0].rung).toBe("category");
    expect(walk[1].rung).toBeNull();
  });

  it("his own set's shape - marketing + IN + full-time: one batch per rung, named, and country only after category", async () => {
    // The filter set from the owner's own screenshot (Marketing & Growth, India, full-time), rebuilt from fixtures so
    // the batch order is visible without the database. One rung a batch: strict, job type, category, country. If the
    // country ever came before the category, this order changes and the test fails.
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const strict = job(UID(1), { title: "Growth Marketer", category: "marketing", location: "Pune, India", country_code: "IN", country: "IN", job_type: "full-time", posted_at: at(0), created_at: at(0) });
    const otherType = job(UID(2), { title: "Growth Marketer", category: "marketing", location: "Pune, India", country_code: "IN", country: "IN", job_type: "part-time", posted_at: at(1), created_at: at(1) });
    const offCategory = job(UID(3), { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN", job_type: "full-time", posted_at: at(2), created_at: at(2) });
    const outOfCountry = job(UID(4), { title: "Growth Marketer", category: "marketing", location: "Remote", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", country_code: "US", country: "US", job_type: "full-time", posted_at: at(3), created_at: at(3) });
    state.tables.jobs = [strict, otherType, offCategory, outOfCountry];
    state.tables.jobs_public = state.tables.jobs;
    const walk = await walkBatches("&category=marketing&country_code=IN&jobType=full-time");
    expect(walk.map((b) => b.ids)).toEqual([[UID(1)], [UID(2)], [UID(3)], [UID(4)]]);
    expect(walk.map((b) => b.relaxations)).toEqual([[[]], [["job_type"]], [["category"]], [["other_countries"]]]);
    expect(walk.map((b) => b.rung)).toEqual(["job_type", "category", "other_countries", null]);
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
// page 41 was sales and marketing with rung "category", and the pool's own oldest row was 11 Dec - engineering posted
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
  it("a short cursor page ends short and hands the ladder on instead of filling itself", async () => {
    // Owner 14 Dec: "Wo niche nhi jaa rha he". Measured signed in on marketing + IN + full-time: page 2 served 22 and
    // answered hasNextPage false with no cursor. Owner, 15 Dec: a page that underfills ends short and the rung it hands
    // on rides in its cursor - it does not borrow the next rung to fill itself, and it does not fall through to the
    // all-filters-dropped terminal read.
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
    // Ten strict rows left below the anchor: the page is those ten, short, and the cursor says the category rung is next.
    expect(secondBody.jobs).toHaveLength(10);
    expect(secondBody.hasNextPage).toBe(true);
    expect(parseFeedTailCursor(secondBody.nextCursor)?.rung).toBe("category");
    for (const j of secondBody.jobs) expect(j.tierProvenance.relaxations).toEqual([]);
    // And nothing already served comes back.
    const served = new Set(firstBody.jobs.map((j: any) => j.id));
    expect(secondBody.jobs.some((j: any) => served.has(j.id))).toBe(false);

    // The batch after it is the category rung and nothing else, and it is the last rung, so it ends.
    const third = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=2&cursor=${encodeURIComponent(secondBody.nextCursor)}&category=engineering`, { headers: { Authorization: "Bearer tok-free" } }));
    const thirdBody = await third.json();
    expect(thirdBody.jobs).toHaveLength(20);
    for (const j of thirdBody.jobs) expect(j.tierProvenance.relaxations).toEqual(["category"]);
    expect(thirdBody.nextCursor).toBeFalsy();
    expect(thirdBody.hasNextPage).toBe(false);
  });

  it("a genuinely exhausted set reports the end, and it does not promise a rung that has nothing", async () => {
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
    // Five rows left and the category rung behind them is empty. The page is those five, short, and it ends: it does not
    // hand on a rung that has nothing, because the page after it would be an empty page in the middle of a feed - which
    // a reader cannot tell from a broken list (owner, 15 Dec, measured as a dead sentinel on a clean build).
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

  it("a cursor at the end of the strict rows hands the ladder on instead of ending the list", async () => {
    // Owner, 15 Dec: the cursor carries the rung, and a hand-built cursor is no longer a cursor at all - an unsigned one
    // reads as "no cursor" (there is a test for that), so this walks with the cursors the route actually mints.
    const url = "http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering";
    const first = await (await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }))).json();
    expect(first.jobs).toHaveLength(25);
    const second = await (await GET(new Request(`${url}&cursor=${encodeURIComponent(first.nextCursor)}`, { headers: { Authorization: "Bearer tok-free" } }))).json();
    // The strict rows left below the anchor, a short page, and the category rung handed on in the cursor.
    expect(second.jobs).toHaveLength(5);
    expect(parseFeedTailCursor(second.nextCursor)?.rung).toBe("category");
    const third = await (await GET(new Request(`${url}&cursor=${encodeURIComponent(second.nextCursor)}`, { headers: { Authorization: "Bearer tok-free" } }))).json();
    expect(third.jobs.length).toBeGreaterThan(0);
    for (const j of third.jobs) {
      expect(j.tierProvenance.relaxations).toContain("category");
      expect(j.tierProvenance.tier).toBeGreaterThan(0);
    }
    expect(third.relaxed?.rungs).toContain("category");
    // Nothing already served comes back.
    const seen = new Set([...first.jobs, ...second.jobs].map((j: any) => j.id));
    expect(third.jobs.some((j: any) => seen.has(j.id))).toBe(false);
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
  afterEach(() => { ladderTail.fail = false; ladderTail.failOnce = false; });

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

// Owner, 15 Dec, via main, the rule that replaces the cascade: one relaxed rung per batch, in order, never skipping,
// and a page that underfills ends short rather than borrowing the next rung. The rung lives server-side and only in the
// cursor: no cursor means the strict first rung, and there is no client-echoed rung (a rung the client could send
// back would serve rows outside the reader's filters to anyone who can edit a query string). A short page is normal on
// this feed, so length is never what steps the ladder - the rung in the cursor is.
describe("owner 15 Dec: one rung per batch, and the rung rides in the cursor", () => {
  const rowAt = (i: number) => new Date(base - i * 60_000).toISOString();
  const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const walk = async (qs: string, cursor?: string | null) => {
    const url = `http://localhost/api/jobs/recommended?pageSize=2&page=1${qs}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }));
    return { res, body: await res.json() };
  };
  // Typed at the boundary: `new Set(unknown[])` is `Set<unknown>` and the batch record below declares string[].
  const rungsOnPage = (body: any): string[] =>
    Array.from(new Set<string>(body.jobs.flatMap((j: any) => (j.tierProvenance?.relaxations ?? []) as string[])));

  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const strict = [job(uuid(0), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: rowAt(0), created_at: rowAt(0) })];
    const otherType = [1, 2, 3].map((i) => job(uuid(i), { title: "Frontend Developer", location: "Pune, India", country_code: "IN", country: "IN", job_type: "part-time", posted_at: rowAt(i), created_at: rowAt(i) }));
    const offCategory = [4, 5, 6].map((i) => job(uuid(i), { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN", posted_at: rowAt(i), created_at: rowAt(i) }));
    // The other-countries rung is worldwide-open remote only (row 71 T7), so its rows have to be that shape.
    const outOfCountry = [7, 8].map((i) => job(uuid(i), { title: "Frontend Developer", location: "Remote", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", country_code: "US", country: "US", posted_at: rowAt(i), created_at: rowAt(i) }));
    state.tables.jobs = [...strict, ...otherType, ...offCategory, ...outOfCountry];
    state.tables.jobs_public = state.tables.jobs;
  });

  it("walks strict, job type, category, country - one rung a batch, in order, and never mixes two", async () => {
    const qs = "&category=engineering&jobType=full-time&country_code=IN";
    const seen: string[] = [];
    const batches: Array<{ rung: string | null; served: string[]; rungs: string[]; short: boolean }> = [];
    let cursor: string | null = null;
    for (let i = 0; i < 8; i++) {
      const { body } = await walk(qs, cursor);
      seen.push(...body.jobs.map((j: any) => j.id));
      const parsed = body.nextCursor ? parseFeedTailCursor(body.nextCursor) : null;
      batches.push({ rung: parsed?.rung ?? null, served: body.jobs.map((j: any) => j.id), rungs: rungsOnPage(body), short: body.jobs.length < 2 });
      if (!body.nextCursor) break;
      cursor = body.nextCursor;
    }
    // Every batch serves rows from at most ONE rung, and the order is the settled ladder's: job type, category, country.
    for (const b of batches) expect(b.rungs.length).toBeLessThanOrEqual(1);
    const order = batches.flatMap((b) => b.rungs);
    expect(order).toEqual(["job_type", "job_type", "category", "category", "other_countries"]);
    // Nothing served twice across the whole walk.
    expect(new Set(seen).size).toBe(seen.length);
    // The strict batch is strict, and it hands the ladder on rather than borrowing the job-type row into itself.
    expect(batches[0].served).toEqual([uuid(0)]);
    expect(batches[0].rungs).toEqual([]);
    expect(batches[0].rung).toBe("job_type");
    // A page that underfills ends short: the batch that ran out of job-type rows served one row and still promised the
    // category rung, instead of filling the page with an off-category row.
    const shortBatch = batches.find((b) => b.short && b.rungs[0] === "job_type")!;
    expect(shortBatch.served).toHaveLength(1);
    expect(shortBatch.rung).toBe("category");
    // The last rung either fills or ends: here it ends, with no cursor and no promise.
    const last = batches[batches.length - 1];
    expect(last.rungs).toEqual(["other_countries"]);
    expect(last.rung).toBeNull();
  });

  it("the rung is in the cursor and nowhere else: a cold request with no cursor starts strict, whatever rung it names", async () => {
    const qs = "&category=engineering&jobType=full-time&country_code=IN";
    const first = await walk(qs, null);
    const firstRung = parseFeedTailCursor(first.body.nextCursor)?.rung;
    expect(firstRung).toBe("job_type");
    // A rung sent as a query parameter is not a rung: the cursor is the only carrier.
    const forged = await walk(`${qs}&rung=role`, null);
    expect(rungsOnPage(forged.body)).toEqual([]);
    expect(forged.body.jobs.map((j: any) => j.id)).toEqual([uuid(0)]);
  });
});

// Owner, 14 Dec: the chain must not shorten because a read was slow. The rung read is what decides whether the list goes
// on now that the all-filters-dropped fill is gone (owner, 15 Dec: one rung per batch), so its failure keeps the walk
// where it is - a cursor carrying the rung it could not read - instead of ending the feed on a read that ran out.
// This coverage moved here from route.test.ts, whose Supabase stand-in does not apply a keyset, so a cursor page there
// cannot show whether the walk advanced.
describe("a rung read that does not answer", () => {
  it("says which read did not answer, and hands back no cursor so the press retries the position it already holds", async () => {
    // Owner, 14 Dec: the chain must not shorten because a read was slow - but owner, 15 Dec, a page that served nothing
    // is the end of the list, not a cursor the client cannot tell from a new one. The rung read is what decides whether
    // the list goes on now that the all-filters-dropped fill is gone, so its failure is tested here: the body says the
    // page is degraded, and the answer is the end rather than a re-serve. Coverage moved from route.test.ts, whose
    // Supabase stand-in does not apply a keyset, so a cursor page there could not show what happened at all.
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const strict = [UID(1), UID(2)].map((id, i) => job(id, { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(i), created_at: at(i) }));
    const design = [UID(3), UID(4)].map((id, i) => job(id, { title: "Designer", category: "design", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(10 + i), created_at: at(10 + i) }));
    state.tables.jobs = [...strict, ...design];
    state.tables.jobs_public = state.tables.jobs;
    const url = "http://localhost/api/jobs/recommended?pageSize=50&page=1&category=engineering";
    const first = await (await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }))).json();
    expect(first.jobs.map((j: any) => j.id)).toEqual([UID(1), UID(2)]);
    const cursor = first.nextCursor as string;
    expect(parseFeedTailCursor(cursor)?.rung).toBe("category");

    ladderTail.fail = true;
    let failed: any;
    try {
      failed = await (await GET(new Request(`${url}&cursor=${encodeURIComponent(cursor)}`, { headers: { Authorization: "Bearer tok-free" } }))).json();
    } finally {
      ladderTail.fail = false;
    }
    // Nothing in hand and the read did not answer. The 15 Dec answer was "no cursor", which left the reader with a
    // promise of more and no way to ask for it; owner, 17 Dec, via main, settled it the other way: the position this
    // request was given is handed back, so the press is a RETRY. It is not the echo the 15 Dec note rejects - that was
    // about echoing after serving rows, where "same position" cannot be told from "next page"; here nothing was served.
    expect(failed.jobs).toHaveLength(0);
    expect(failed.degraded).toBe("tail-unavailable");
    expect(failed.degradedRead).toBe("rung");
    // And it says so explicitly (22 Dec): "no cursor, hasNextPage true" is also the shape of a cursor that never
    // advanced, so the client's stall check read this page as the end of the list. The field is the signal now.
    expect(failed.retryRead).toBe("rung");
    expect(failed.hasNextPage).toBe(true);
    // Owner, 17 Dec, via main, from the live walk on build 32a3acfe: this page used to hand back the cursor it was
    // given - the same rung at the same anchor, byte for byte - and following it re-served 25 rows the reader already
    // had while promising more. A cursor the caller cannot tell from the one it sent is not a way forward, so a page
    // that served nothing hands back no cursor at all. Nothing is lost: the client keeps the cursor it sent and its
    // Retry asks again from that position, and the answer still names the read that failed.
    expect(failed.nextCursor).toBeUndefined();
    // The rows are still there for the next load: a fresh request from the first cursor serves the rung.
    const again = await (await GET(new Request(`${url}&cursor=${encodeURIComponent(cursor)}`, { headers: { Authorization: "Bearer tok-free" } }))).json();
    expect(again.jobs.map((j: any) => j.id)).toEqual([UID(3), UID(4)]);
    for (const j of again.jobs) expect(j.tierProvenance.relaxations).toEqual(["category"]);
  });
});

// Owner, 17 Dec, via main: the rung read is the read that decides whether the reader's list goes on, and it had no
// retry while the strict continuation read has had one since 15 Dec. One failed attempt must not cost the page.
describe("a rung read that fails once is retried", () => {
  it("serves the rung's rows on the second attempt and does not mark the page", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const strict = [job(UID(1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(0), created_at: at(0) })];
    const design = [UID(3), UID(4)].map((id, i) => job(id, { title: "Designer", category: "design", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(10 + i), created_at: at(10 + i) }));
    state.tables.jobs = [...strict, ...design];
    state.tables.jobs_public = state.tables.jobs;
    const url = "http://localhost/api/jobs/recommended?pageSize=50&page=1&category=engineering";
    const first = await (await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }))).json();
    const cursor = first.nextCursor as string;
    expect(parseFeedTailCursor(cursor)?.rung).toBe("category");

    ladderTail.failOnce = true;
    let second: any;
    try {
      second = await (await GET(new Request(`${url}&cursor=${encodeURIComponent(cursor)}`, { headers: { Authorization: "Bearer tok-free" } }))).json();
    } finally {
      ladderTail.failOnce = false;
    }
    // The first attempt did not answer; the retry did, so the page is the rung's rows and nothing claims to be degraded.
    expect(second.jobs.map((j: any) => j.id)).toEqual([UID(3), UID(4)]);
    expect(second.degraded).toBeUndefined();
    expect(second.degradedRead).toBeUndefined();
  });
});

// Owner, 15 Dec, via main, after the keeper forged one by hand: a reader can take a server-minted strict cursor, edit its
// last field, and be served rows from a rung they never walked. The jobs are public so nothing leaks, but the ladder
// exists to control how far the feed widens and how fast, and an editable cursor controls nothing. The rung has to be
// signed, and a cursor that fails verification has to be treated exactly like no cursor at all.
describe("owner 15 Dec: a cursor cannot be edited into a wider rung", () => {
  it("a hand-edited rung falls back to strict, and says nothing about why", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    // One strict row against a page of two, so the honest page is short and its cursor carries the rung it hands on.
    const strictRows = [job(UID(1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(0), created_at: at(0) })];
    const offCategory = job(UID(3), { title: "Account Executive", category: "sales", location: "Mumbai, India", country_code: "IN", country: "IN", posted_at: at(10), created_at: at(10) });
    state.tables.jobs = [...strictRows, offCategory];
    state.tables.jobs_public = state.tables.jobs;
    const url = "http://localhost/api/jobs/recommended?pageSize=2&page=1&category=engineering";
    const first = await (await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }))).json();
    expect(first.jobs.map((j: any) => j.id)).toEqual([UID(1)]);
    const honest = parseFeedTailCursor(first.nextCursor)!;
    expect(honest.rung).toBe("category");

    // A strict cursor, minted by the server, with the rung field bolted on by hand.
    const forged = encodeFeedTailCursor({ at: honest.at, id: honest.id }) + "|role";
    const res = await GET(new Request(`${url}&cursor=${encodeURIComponent(forged)}`, { headers: { Authorization: "Bearer tok-free" } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    // Treated as no cursor: the strict batch, and the off-category row is nowhere near it.
    expect(body.jobs.map((j: any) => j.id)).not.toContain(UID(3));
    expect(body.relaxed).toBeUndefined();
    for (const j of body.jobs) expect(j.tierProvenance.relaxations).toEqual([]);
    // And the response says nothing that would tell a prober which part failed.
    expect(body.error).toBeUndefined();
    expect(body.degraded).toBeUndefined();
  });

  // Row 94, 18 Dec: three cases in this describe wait on the route's own retry budgets, so they take 1.2-3.2s here at
  // rest - most of vitest's 5,000ms default spent before any shard load. On a 412-second shard that is a coin flip, so
  // each carries a 20,000ms ceiling. The ceilings are headroom, not a claim about how long a retry should take.
  it("a continuation read that times out is retried on the fallback budget, so the retry can succeed", async () => {
    // Keeper, 15 Dec, live on eede4724: the SAME cursor answered 200 + zero rows + hasNextPage false with no
    // x-cm-degraded, then 24 rows on the next press. The continuation read had a 1200ms budget and its timeout path
    // set nothing, so the answer lied by omission.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "9000";
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const rows = Array.from({ length: 60 }, (_, i) => job(UID(i + 1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(Date.parse("2026-12-01T00:00:00Z") - i * 60_000).toISOString() }));
    state.tables = { jobs: rows, jobs_public: rows, subscriptions: [], user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }] };
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    expect(firstBody.nextCursor).toBeTruthy();

    state.jobQueries = 0;
    state.poolQueries = 0;
    state.hangJobsQueryNo = 2;   // the continuation read itself never answers
    state.slowJobsQueryNo = 3;   // the retry takes 2s: only the fallback budget can hold it
    state.slowMs = 2000;
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=1&cursor=${encodeURIComponent(firstBody.nextCursor)}`, { headers: { Authorization: "Bearer tok-free" } }));
    const body = await res.json();
    delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    // 1. the retry happened at all
    expect(state.jobQueries).toBeGreaterThanOrEqual(3);
    // 2. it ran on the fallback budget, not the same 1200ms: a 2s retry only answers if the budget is bigger
    expect(res.status).toBe(200);
    expect(body.jobs.length).toBeGreaterThan(0);
    // 3. and the page is a real page, not an empty end
    expect(res.status === 200 && body.jobs.length === 0 && body.hasNextPage === false).toBe(false);
  }, 20000);

  it("a cursor that never answers after the retry ends marked, never as a 200 with an empty end", async () => {
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "9000";
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const rows = Array.from({ length: 60 }, (_, i) => job(UID(i + 1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(Date.parse("2026-12-01T00:00:00Z") - i * 60_000).toISOString() }));
    state.tables = { jobs: rows, jobs_public: rows, subscriptions: [], user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }] };
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    expect(firstBody.nextCursor).toBeTruthy();

    state.jobQueries = 0;
    state.poolQueries = 0;
    state.hangJobsQueryNo = 2;   // the continuation read never answers
    state.failJobsQueryNo = 3;   // and the retry fails
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=1&cursor=${encodeURIComponent(firstBody.nextCursor)}`, { headers: { Authorization: "Bearer tok-free" } }));
    const body = await res.json();
    const marker = res.headers.get("x-cm-degraded");
    delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    // The exact shape the walk found is forbidden: 200, no rows, hasNextPage false, and no marker.
    expect(res.status === 200 && body.jobs.length === 0 && body.hasNextPage === false && !marker).toBe(false);
    // What it is instead (2 Jan 2027): the page no longer serves the pool's head, so it carries no rows at all, and the
    // answer is the degraded-empty 503 the client retries on - still never a bare "that is the end". `degraded` names
    // the rule (a degraded answer composed to zero rows); `degradedReason` still names the read that gave way.
    expect(res.status).toBe(503);
    expect(marker).toBe("pool-timeout-empty");
    expect(res.headers.get("x-cm-degraded-reason")).toBe("continuation-timeout");
    expect(body.jobs).toEqual([]);
  }, 20000);

  /* 23 Dec: the walk's live page reported `degraded` with continuation-timeout and drew 5 scored rows and 24 "NOT
     SCORED YET" out of 29. The deadline-fallback path counts 6 of 6 scored, so it cannot produce 24 placeholders - the
     question is whether the continuation path does. These cells print the same two numbers for a normal first page and
     for a continuation-timeout page, so the comparison is one read rather than an inference. */
  const scoreCounts = (body: any) => {
    const rows = body.jobs || [];
    const scored = rows.filter((j: any) => typeof j.matchScore === "number");
    const stamped = rows.filter((j: any) => typeof j.scoreRevision === "string" && j.scoreRevision.length > 0);
    return {
      rows: rows.length, scored: scored.length, unscored: rows.length - scored.length, stamped: stamped.length,
      stampedWithoutScore: stamped.filter((j: any) => typeof j.matchScore !== "number").length,
      scoredWithoutStamp: scored.filter((j: any) => typeof j.scoreRevision !== "string").length,
    };
  };

  // No resume in this harness: `u1` has preferences and no parsed resume, so nothing can be scored and the count is 0
  // of 25 on every page, degraded or not. That is itself the finding - this harness cannot produce the walk's mixed
  // page (5 scored, 24 placeholders), so the mixed page is not this path dropping scores it had.
  it("a normal first page: the same two numbers, printed", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const rows = Array.from({ length: 60 }, (_, i) => job(UID(i + 1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(Date.parse("2026-12-01T00:00:00Z") - i * 60_000).toISOString() }));
    state.tables = { jobs: rows, jobs_public: rows, subscriptions: [], user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }] };
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const body = await first.json();
    const c = scoreCounts(body);
    console.log("first page counts:", JSON.stringify(c));
    expect(c.rows).toBeGreaterThan(0);
    expect(c.stampedWithoutScore).toBe(0);
    expect(c.scoredWithoutStamp).toBe(0);
  }, 20000);

  it("a continuation-timeout page: the same two numbers, printed", async () => {
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "9000";
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const rows = Array.from({ length: 60 }, (_, i) => job(UID(i + 1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(Date.parse("2026-12-01T00:00:00Z") - i * 60_000).toISOString() }));
    state.tables = { jobs: rows, jobs_public: rows, subscriptions: [], user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }] };
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    expect(firstBody.nextCursor).toBeTruthy();

    state.jobQueries = 0;
    state.poolQueries = 0;
    state.hangJobsQueryNo = 2;   // the continuation read never answers
    state.failJobsQueryNo = 3;   // and the retry fails
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=1&cursor=${encodeURIComponent(firstBody.nextCursor)}`, { headers: { Authorization: "Bearer tok-free" } }));
    const body = await res.json();
    delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    // 2 Jan 2027: this page serves nothing now, so the answer is the degraded-empty 503 and the read that gave way is
    // named beside it. The counts below are over an empty page, which is the answer to the 23 Dec question: this path
    // can no longer put a placeholder on a page, because it no longer puts a page.
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-empty");
    expect(res.headers.get("x-cm-degraded-reason")).toBe("continuation-timeout");
    expect(body.jobs).toEqual([]);
    const c = scoreCounts(body);
    console.log("continuation-timeout counts:", JSON.stringify(c));
    // The rule the 20 Dec comment describes, over this path too: a row with no score carries no stamp, and a scored row
    // carries the Free lane's stamp. The count above is what says whether this path can produce the walk's placeholders.
    expect(c.stampedWithoutScore, "a revision on a row with no score").toBe(0);
    for (const row of body.jobs.filter((j: any) => typeof j.matchScore === "number")) {
      expect(String(row.scoreRevision), `row ${row.id} scored but not stamped`).toContain(".f.");
    }
  }, 20000);

  /* 23 Dec, the harness main asked for: the two cells above could not have found the walk's 24 placeholders, because
     their reader has no parsed resume and therefore nothing to score - every page reads 0 of 25, degraded or not, and
     the green means nothing. This reader has a parsed resume, so a page CAN score, and the answers entry is cold (no
     `feedanswers:` cache is written in a test run), so the read has to do the work. Same reader, two pages. */
  const SCORING_PROFILE = {
    jobTitles: ["Frontend Developer"], skills: ["JavaScript", "TypeScript", "React"], yearsOfExperience: 3,
    education: [], location: "Bengaluru, India", preferredRoles: ["Frontend Developer"],
  };
  const withResume = (rows: any[]) => ({
    jobs: rows, jobs_public: rows, subscriptions: [],
    user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }],
    onboarding_resume_profiles: [{ user_id: "u1", profile: SCORING_PROFILE, parse_status: "parsed", source_storage_path: "p1" }],
    onboarding_resume_uploads: [{ user_id: "u1", storage_path: "p1" }],
  });

  it("a reader with a parsed resume: a normal page scores every row", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    // The resume read is behind this flag and the flag is opt-in by exact string (`config/onboarding.ts:41-45`), so
    // without it the route never asks for the resume and this reader scores nothing - the same nothing the previous
    // harness measured.
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    const rows = Array.from({ length: 60 }, (_, i) => job(UID(i + 1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(Date.parse("2026-12-01T00:00:00Z") - i * 60_000).toISOString() }));
    state.tables = withResume(rows);
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const body = await first.json();
    const c = scoreCounts(body);
    console.log("scoring reader, normal page:", JSON.stringify(c));
    // The harness can score at all, which is the thing the previous one could not do. If this is 0 the rest of this
    // case proves nothing and the case fails here rather than passing for the wrong reason.
    expect(c.scored, "a reader with a resume and a cold answers entry scored nothing").toBeGreaterThan(0);
    expect(c.stampedWithoutScore).toBe(0);
  }, 20000);

  it("the same reader on a continuation-timeout page: the count, printed", async () => {
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "9000";
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const rows = Array.from({ length: 60 }, (_, i) => job(UID(i + 1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(Date.parse("2026-12-01T00:00:00Z") - i * 60_000).toISOString() }));
    state.tables = withResume(rows);
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    expect(firstBody.nextCursor).toBeTruthy();
    state.jobQueries = 0;
    state.poolQueries = 0;
    state.hangJobsQueryNo = 2;
    state.failJobsQueryNo = 3;
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=1&cursor=${encodeURIComponent(firstBody.nextCursor)}`, { headers: { Authorization: "Bearer tok-free" } }));
    const body = await res.json();
    delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    // 2 Jan 2027: this page serves nothing now, so the answer is the degraded-empty 503 and the read that gave way is
    // named beside it. The counts below are over an empty page, which is the answer to the 23 Dec question: this path
    // can no longer put a placeholder on a page, because it no longer puts a page.
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-empty");
    expect(res.headers.get("x-cm-degraded-reason")).toBe("continuation-timeout");
    expect(body.jobs).toEqual([]);
    const c = scoreCounts(body);
    console.log("scoring reader, continuation-timeout page:", JSON.stringify(c));
    // The rule, over this path and this reader: no revision without a score, and a scored row carries the Free lane.
    expect(c.stampedWithoutScore).toBe(0);
    for (const row of body.jobs.filter((j: any) => typeof j.matchScore === "number")) {
      expect(String(row.scoreRevision), `row ${row.id} scored but not stamped`).toContain(".f.");
    }
  }, 20000);

  it("a timed-out continuation keeps the cursor the client asks with, not only the promise", async () => {
    // Owner, 16 Dec, from the live 71-card stop: a page whose continuation timed out came back with hasNextPage true and
    // NO cursor, and the rows it carried were the ones the reader already had. hasNextPage true with nothing to ask with
    // is the one state a client cannot act on - it can neither continue nor honestly end. The two decisions are made in
    // different places, which is how they came apart: the degraded override restores the promise at the response, and the
    // stuck-walk rule drops the cursor. A failed read is not evidence of no progress, so the cursor the client sent is
    // handed back and the next press is a retry.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "9000";
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const rows = Array.from({ length: 60 }, (_, i) => job(UID(i + 1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(Date.parse("2026-12-01T00:00:00Z") - i * 60_000).toISOString() }));
    state.tables = { jobs: rows, jobs_public: rows, subscriptions: [], user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }] };
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    expect(firstBody.nextCursor).toBeTruthy();

    state.jobQueries = 0;
    state.poolQueries = 0;
    state.hangJobsQueryNo = 2;   // the continuation read never answers
    state.failJobsQueryNo = 3;   // and the retry fails too
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=1&cursor=${encodeURIComponent(firstBody.nextCursor)}`, { headers: { Authorization: "Bearer tok-free" } }));
    const body = await res.json();
    delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("pool-timeout-empty");
    expect(res.headers.get("x-cm-degraded-reason")).toBe("continuation-timeout");
    // The pair this cell used to pin - hasNextPage true plus the cursor it sent - was the answer while the page carried
    // the pool's head. With nothing served (2 Jan 2027) the answer is an error the client retries on, and there is no
    // cursor to hand back because no position moved. Retry-After is what asks again.
    expect(body.jobs).toEqual([]);
    expect(body.nextCursor ?? null).toBeNull();
  }, 20000);

  const emptyContinuation = async () => {
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "9000";
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const rows = Array.from({ length: 30 }, (_, i) => job(UID(i + 1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: new Date(Date.parse("2026-12-01T00:00:00Z") - i * 60_000).toISOString() }));
    state.tables = { jobs: rows, jobs_public: rows, subscriptions: [], user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }] };
    const first = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering", { headers: { Authorization: "Bearer tok-free" } }));
    const firstBody = await first.json();
    expect(firstBody.nextCursor).toBeTruthy();
    // Nothing left below the anchor: the strict continuation finds no rows, so the tail read is the one that decides.
    state.tables = { ...state.tables, jobs: rows.slice(0, 25), jobs_public: rows.slice(0, 25) };
    state.jobQueries = 0;
    state.poolQueries = 0;
    return firstBody.nextCursor as string;
  };

  it("an empty page whose tail read failed is not the end: it keeps hasNextPage true and says why", async () => {
    // Keeper, 15 Dec, live: pages 2-7 fine, then 0 rows + degraded "tail-unavailable" + hasNextPage false after 4.9s.
    // The marker was already there; the lie was the empty page forcing hasNextPage false on a read that did not answer.
    const cursor = await emptyContinuation();
    // 1: pool, 2: strict continuation, and from 3 on every read fails - the read that would have filled this page.
    state.failJobsFrom = 3;
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=1&cursor=${encodeURIComponent(cursor)}`, { headers: { Authorization: "Bearer tok-free" } }));
    const body = await res.json();
    delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    expect(body.degraded).toBe("tail-unavailable");
    expect(body.jobs).toHaveLength(0);
    // A read that did not answer is not evidence of the end, and the field names which read to retry (22 Dec).
    expect(body.hasNextPage).toBe(true);
    expect(body.retryRead).toBe(body.degradedRead);
    // Owner, 17 Dec, via main, from the live walk on build 32a3acfe: this page used to hand the reader's own cursor
    // back, on the 16 Dec reasoning that a retry at the same position is not a repeat. The live walk showed what that
    // costs - the client read the handed-back cursor as the next page, got 25 rows it already had, deduped them to
    // nothing and re-issued the same anchor. A cursor the caller cannot tell from the one it sent is not a way forward,
    // so a page that served nothing hands back none; the client keeps the cursor it sent and its Retry asks from there.
    // hasNextPage stays true above: the promise is about the list, the cursor is about this page.
    expect(body.nextCursor).toBeUndefined();
  });

  it("a genuinely exhausted pool still ends cleanly, with the end state the page already has", async () => {
    const cursor = await emptyContinuation();
    const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=25&page=1&cursor=${encodeURIComponent(cursor)}`, { headers: { Authorization: "Bearer tok-free" } }));
    const body = await res.json();
    delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    // Every read answered and there was nothing left: that IS the end, and it must not be dressed as a retry state.
    expect(body.jobs).toHaveLength(0);
    expect(body.hasNextPage).toBe(false);
    expect(body.degraded).toBeUndefined();
  });

  it("a cursor page whose filling read was reached and failed keeps hasNextPage true, marked, and hands its position back", async () => {
    // Keeper, 15 Dec: the earlier fixture emptied the corpus, so the strict continuation short-circuited and the tail
    // read was never consulted - the case passed without exercising what it named. Here the corpus has rows, the
    // request carries a cursor, and the seam proves the tail read was actually reached before it failed.
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const strict = [UID(1), UID(2)].map((id, i) => job(id, { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(i), created_at: at(i) }));
    const design = [UID(3), UID(4)].map((id, i) => job(id, { title: "Designer", category: "design", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(10 + i), created_at: at(10 + i) }));
    state.tables.jobs = [...strict, ...design];
    state.tables.jobs_public = state.tables.jobs;
    const url = "http://localhost/api/jobs/recommended?pageSize=50&page=1&category=engineering";
    const first = await (await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }))).json();
    expect(first.jobs.map((j: any) => j.id)).toEqual([UID(1), UID(2)]);
    const cursor = first.nextCursor as string;

    ladderTail.calls = 0;
    ladderTail.fail = true;
    let failed: any;
    try {
      failed = await (await GET(new Request(`${url}&cursor=${encodeURIComponent(cursor)}`, { headers: { Authorization: "Bearer tok-free" } }))).json();
    } finally {
      ladderTail.fail = false;
    }
    // The read this case is about was reached, or the assertions below prove nothing.
    expect(ladderTail.calls).toBeGreaterThan(0);
    expect(failed.jobs).toHaveLength(0);
    expect(failed.degraded).toBe("tail-unavailable");
    expect(failed.degradedRead).toBe("rung");
    // And it says so explicitly (22 Dec): "no cursor, hasNextPage true" is also the shape of a cursor that never
    // advanced, so the client's stall check read this page as the end of the list. The field is the signal now.
    expect(failed.retryRead).toBe("rung");
    expect(failed.hasNextPage).toBe(true);
    // Same rule as the case above: a page that served nothing hands back no cursor.
    expect(failed.nextCursor).toBeUndefined();
  });


  it("serves no relaxed-category row until the category's own rows are exhausted, and marks the one it does", async () => {
    // Owner, 13 Dec (the Design-search screenshot) and 14 Dec (category loosens, provenance in the data, nothing on the
    // card). Main, 16 Dec: the rung that admits an off-category row is the category rung, and the data must say so.
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const eng = Array.from({ length: 30 }, (_, i) => job(UID(i + 1), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(i), created_at: at(i) }));
    const design = Array.from({ length: 20 }, (_, i) => job(UID(500 + i), { title: "Frontend Developer", category: "design", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(100 + i), created_at: at(100 + i) }));
    state.tables.jobs = [...eng, ...design];
    state.tables.jobs_public = state.tables.jobs;

    const served: Array<{ id: string; relaxations: string[] }> = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const url: string = `http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const body: any = await (await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }))).json();
      for (const j of body.jobs) served.push({ id: j.id, relaxations: j.tierProvenance?.relaxations ?? [] });
      if (!body.nextCursor) break;
      cursor = body.nextCursor;
    }
    const isDesign = (id: string) => Number(id.slice(-12)) >= 500;
    const firstRelaxed = served.findIndex((r) => isDesign(r.id));
    if (firstRelaxed !== -1) {
      expect(served.slice(0, firstRelaxed).filter((r) => !isDesign(r.id)).length).toBe(eng.length);
      expect(served[firstRelaxed].relaxations).toContain("category");
    }
    expect(new Set(served.map((r) => r.id)).size).toBe(served.length);
  });
});

// Owner, 16 Dec, via main: a rung's rows are the rows that match the RELAXED filter and do NOT match the STRICT one.
// Before this every rung was read below the reader's cursor, so a deep walk's remaining rungs all read dry and the feed
// ended with rows still in the corpus (live: 1,590 rows, hasNextPage false, place/category/country never relaxed).
//
// The fixtures below are one row per rung, each row failing exactly one strict dimension and passing the rest. The walk
// therefore proves, rung by rung, that the rung serves rows failing its own dimension, never a row that passes it, and
// that the strict row is served once and only once.
describe("owner 16 Dec: a rung is a list of rows the reader's own filters never served", () => {
  const rowAt = (i: number) => new Date(base - i * 60_000).toISOString();
  const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const qs = "&category=engineering&jobType=full-time&level=mid&datePosted=7d&country_code=IN";
  const inIndia = { location: "Bengaluru, India", country_code: "IN", country: "IN" };

  const walk = async (cursor?: string | null) => {
    const url = `http://localhost/api/jobs/recommended?pageSize=50&page=1${qs}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }));
    return { res, body: await res.json() };
  };

  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const rows = [
      // Strict: passes every dimension, so it belongs to the strict pool and to no rung. Also worldwide-open remote on
      // purpose: the country rung's own scope admits it, so if that rung did not exclude the reader's own country it
      // would re-serve this row and the assertion below would catch it.
      job(uuid(1), { title: "Frontend Developer", job_type: "full-time", posted_at: rowAt(1), created_at: rowAt(1), remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", ...inIndia }),
      // Job type only: engineering, mid, recent, IN - but part-time.
      job(uuid(2), { title: "Frontend Developer", job_type: "part-time", posted_at: rowAt(2), created_at: rowAt(2), ...inIndia }),
      // Category only: full-time, mid, recent, IN - but sales.
      job(uuid(3), { title: "Account Executive", category: "sales", job_type: "full-time", posted_at: rowAt(3), created_at: rowAt(3), ...inIndia }),
      // Seniority only: engineering, full-time, recent, IN - but a director title, which the mid level excludes.
      job(uuid(4), { title: "Director of Engineering", job_type: "full-time", posted_at: rowAt(4), created_at: rowAt(4), ...inIndia }),
      // Date only: engineering, full-time, mid, IN - but posted 40 days ago, outside the 7d window.
      job(uuid(5), { title: "Frontend Developer", job_type: "full-time", posted_at: new Date(Date.now() - 40 * DAY).toISOString(), created_at: new Date(Date.now() - 40 * DAY).toISOString(), ...inIndia }),
      // Country only: engineering, full-time, mid, recent - but not in India, and worldwide-open remote so the
      // other-countries rung's own scope admits it.
      job(uuid(6), { title: "Frontend Developer", job_type: "full-time", posted_at: rowAt(6), created_at: rowAt(6), location: "Remote", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", country_code: "US", country: "US" }),
    ];
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
  });

  it("walks the ladder in order and each rung serves only rows that fail its own strict dimension", async () => {
    const cutoff = new Date(Date.now() - 7 * DAY).toISOString();
    const batches: Array<{ rung: string | null; rows: any[]; rungAnchor: any }> = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const { body } = await walk(cursor);
      const parsed = body.nextCursor ? parseFeedTailCursor(body.nextCursor) : null;
      batches.push({ rung: parsed?.rung ?? null, rows: body.jobs, rungAnchor: parsed?.rungAnchor ?? null });
      if (!body.nextCursor) break;
      cursor = body.nextCursor;
    }

    // The strict batch is strict, and hands the first rung on.
    expect(batches[0].rows.map((j: any) => j.id)).toEqual([uuid(1)]);
    // 20 Dec: the window is not a rung, so the first rung the walk hands on is job type.
    expect(batches[0].rung).toBe("job_type");

    const byRung = (rung: string) => batches.filter((b) => b.rows.some((j: any) => j.tierProvenance?.relaxations?.[0] === rung));

    // DATE: no rung relaxes the window any more (20 Dec), so the 40-day-old row is never served at all and no batch
    // claims a date relaxation. A rung is a list of rows the reader's own filters never served, and a filter whose
    // violation a card cannot show must not give way - the page is short and says so instead.
    expect(byRung("date")).toEqual([]);
    expect(batches.flatMap((b) => b.rows.map((j: any) => j.id))).not.toContain(uuid(5));
    // And the window is still enforced on what IS served - it stopped relaxing, it did not stop applying. Every row
    // the walk serves is inside the cutoff (or undated, which the window has never excluded), so the cell pins the
    // window itself rather than resting on one id being absent.
    for (const row of batches.flatMap((b) => b.rows)) {
      expect(row.posted_at == null || row.posted_at >= cutoff, `served row ${row.id} is inside the 7d window`).toBe(true);
    }

    // JOB TYPE: not full-time, and never the full-time row the strict pool served.
    const typeBatch = byRung("job_type");
    expect(typeBatch.flatMap((b) => b.rows.map((j: any) => j.id))).toEqual([uuid(2)]);
    for (const row of typeBatch.flatMap((b) => b.rows)) expect(String(row.job_type)).not.toBe("full-time");

    // SENIORITY: a title the mid level excludes (director/lead/entry/intern), and nothing the level admits.
    const seniorityBatch = byRung("seniority");
    expect(seniorityBatch.flatMap((b) => b.rows.map((j: any) => j.id))).toEqual([uuid(4)]);
    for (const row of seniorityBatch.flatMap((b) => b.rows)) expect(String(row.title)).toMatch(/director|lead|principal|staff|junior|entry|intern/i);

    // CATEGORY: off the reader's own category, and never an engineering row.
    const categoryBatch = byRung("category");
    expect(categoryBatch.flatMap((b) => b.rows.map((j: any) => j.id))).toEqual([uuid(3)]);
    for (const row of categoryBatch.flatMap((b) => b.rows)) expect(String(row.category)).not.toBe("engineering");

    // COUNTRY: outside the reader's country, still worldwide-open remote.
    const countryBatch = byRung("other_countries");
    expect(countryBatch.flatMap((b) => b.rows.map((j: any) => j.id))).toEqual([uuid(6)]);
    for (const row of countryBatch.flatMap((b) => b.rows)) {
      expect(String(row.country_code)).not.toBe("IN");
      expect(row.remote).toBe(true);
    }

    // Every rung fired, in the settled order, and the strict row was served exactly once across the whole walk.
    expect(batches.map((b) => b.rows[0]?.tierProvenance?.relaxations?.[0] ?? null).filter(Boolean))
      .toEqual(["job_type", "seniority", "category", "other_countries"]);
    const allIds = batches.flatMap((b) => b.rows.map((j: any) => j.id));
    expect(allIds.filter((id) => id === uuid(1))).toHaveLength(1);
    expect(new Set(allIds).size).toBe(allIds.length);
    // The walk ends only after the last rung has been walked, and it says so without promising another page.
    expect(batches[batches.length - 1].rung).toBeNull();
  });

  it("a rung's own anchor is carried in the cursor, so a deep rung continues instead of restarting", async () => {
    // Two rows on the job-type rung, a page of one: the second batch must read BELOW the first row, not from the top.
    const rows = [
      job(uuid(1), { title: "Frontend Developer", job_type: "full-time", posted_at: rowAt(1), created_at: rowAt(1), ...inIndia }),
      job(uuid(2), { title: "Frontend Developer", job_type: "part-time", posted_at: rowAt(2), created_at: rowAt(2), ...inIndia }),
      job(uuid(3), { title: "Backend Developer", job_type: "contract", posted_at: rowAt(3), created_at: rowAt(3), ...inIndia }),
    ];
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
    const one = async (cursor?: string | null) => {
      const url = `http://localhost/api/jobs/recommended?pageSize=1&page=1&category=engineering&jobType=full-time&country_code=IN${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }));
      return await res.json();
    };
    // strict (row 1) -> job type rung: row 2, then row 3, each anchored on the row before it.
    const first = await one(null);
    const second = await one(first.nextCursor);
    expect(second.jobs.map((j: any) => j.id)).toEqual([uuid(2)]);
    const secondCursor = parseFeedTailCursor(second.nextCursor);
    expect(secondCursor?.rung).toBe("job_type");
    expect(secondCursor?.rungAnchor).toEqual({ at: rowAt(2), id: uuid(2) });
    const third = await one(second.nextCursor);
    expect(third.jobs.map((j: any) => j.id)).toEqual([uuid(3)]);
    // The reader's own anchor did not move: the rung's position is its own, and a relaxed batch can be newer than the
    // last strict row (owner, 16 Dec).
    expect(parseFeedTailCursor(third.nextCursor)?.at ?? first.nextCursor.split("|")[1]).toBe(first.nextCursor.split("|")[1]);
  });
});

// Owner, 16 Dec, via main: a page whose SQL read was FULL but whose rows were filtered afterwards (an excluded skill,
// the eligibility authority) was read as "the strict filters are finished". The short page then handed the ladder on,
// the cursor minted a rung, and every eligible row of the reader's own filters below that anchor was gone for good - a
// silent truncation of the reader's filter set, which is worse than the stall this strand started with.
//
// The shape of the defect, exactly: the read below the anchor is full, two of its rows are dropped after the read, and
// an eligible strict row sits below them. That row must be served on the next batch, not skipped.
describe("owner 16 Dec: a full read with rows filtered out is not the end of the strict walk", () => {
  const rowAt = (i: number) => new Date(base - i * 60_000).toISOString();
  const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const qs = "&category=engineering&jobType=full-time&country_code=IN";
  const inIndia = { location: "Bengaluru, India", country_code: "IN", country: "IN" };
  const cursorFor = (i: number) => signFeedTailCursor({ at: rowAt(i), id: uuid(i) }, "service-role-fake");

  // The filter has to run for this cell's subject to exist, so it is turned on for the cell rather than inherited
  // from a default that can change (27 Dec 2026: the default went back to OFF unless the variable is exactly 1).
  // Flipping the expectation instead would leave the walk unguarded while the cell still passed.
  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    process.env.CM_EXCLUDED_SKILLS_KEYS = "1";
    const rows = [
      job(uuid(0), { title: "Frontend Developer", job_type: "full-time", posted_at: rowAt(0), created_at: rowAt(0), ...inIndia }),
      job(uuid(1), { title: "Frontend Developer", job_type: "full-time", posted_at: rowAt(1), created_at: rowAt(1), ...inIndia }),
      // Dropped after the read: the reader excluded this skill. Both sit above the eligible row below them.
      job(uuid(2), { title: "Frontend Developer", job_type: "full-time", posted_at: rowAt(2), created_at: rowAt(2), skills: ["python"], ...inIndia }),
      job(uuid(3), { title: "Frontend Developer", job_type: "full-time", posted_at: rowAt(3), created_at: rowAt(3), skills: ["python"], ...inIndia }),
      // Eligible, and BELOW the dropped rows: this is the row that used to disappear with the whole strict walk.
      job(uuid(4), { title: "Frontend Developer", job_type: "full-time", posted_at: rowAt(4), created_at: rowAt(4), ...inIndia }),
      job(uuid(5), { title: "Frontend Developer", job_type: "full-time", posted_at: rowAt(5), created_at: rowAt(5), ...inIndia }),
    ];
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
  });
  afterEach(() => { delete process.env.CM_EXCLUDED_SKILLS_KEYS; });

  it("keeps the walk strict when the read was full, so the eligible row below the dropped ones is served", async () => {
    // A deep-page cursor anchored on row 1: the window below it is rows 2,3,4,5 - full for a page of two, with two of
    // its rows dropped after the read.
    const cursor = await cursorFor(1);
    const excluded = encodeURIComponent(JSON.stringify(["python"]));
    const get = async (c: string) => {
      const url = `http://localhost/api/jobs/recommended?pageSize=2&page=1${qs}&excludedSkills=${excluded}&cursor=${encodeURIComponent(c)}`;
      const res = await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }));
      return await res.json();
    };
    const first = await get(cursor);
    // The page is short because two of its rows were dropped, and it serves the one eligible row it found.
    expect(first.jobs.map((j: any) => j.id)).toEqual([uuid(4)]);
    expect(first.hasNextPage).toBe(true);
    // It does not hand the ladder on: the reader's own filters still have rows below this anchor.
    expect(parseFeedTailCursor(first.nextCursor)?.rung ?? null).toBeNull();
    // And the next batch serves the row that the handover used to skip.
    const second = await get(first.nextCursor);
    expect(second.jobs.map((j: any) => j.id)).toEqual([uuid(5)]);
    expect(second.jobs[0].tierProvenance?.relaxations ?? []).toEqual([]);
  });
});

// Main, 22 Dec 2026: a reader in a place with no inventory was served a bare empty list - no rows, no cursor, and
// `x-cm-relaxed: none` (live on build 4c47db88da8c: /api/jobs/recommended?location=Kohima answered 0 rows). A place
// with nothing in it is not a broken feed, so page one now steps the ladder in the same answer instead of ending the
// list. The walk starts at the ladder's first rung, never at the place by name: the order is the ladder's.
describe("page one of a place with no inventory", () => {
  const ask = (qs: string) => GET(new Request(`http://localhost/api/jobs/recommended?pageSize=50${qs}`, {
    headers: { Authorization: "Bearer tok-free" },
  }));

  it("widens once, serves rows, and names the rung that gave way", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const r = await ask("&location=Kohima&country_code=IN&country=IN");
    const body = await r.json();

    // Before this change the same request was a 200 with `jobs: []`, no cursor and `x-cm-relaxed: none`.
    expect(r.status, JSON.stringify(body)).toBe(200);
    expect(body.jobs.length, "rows, not an empty list").toBeGreaterThan(0);
    expect(r.headers.get("x-cm-relaxed")).toBe("place");
    expect(body.relaxed?.rungs).toEqual(["place"]);
    expect(body.relaxed?.labels).toEqual(["Location"]);
    // The rows say it too, so the card can: a widened row that reads as a strict one is the silent widening.
    for (const j of body.jobs) expect(j.tierProvenance?.relaxations ?? []).toEqual(["place"]);
  });

  it("leaves a place that has rows exactly as it was", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const r = await ask("&location=Bengaluru&country_code=IN&country=IN");
    const body = await r.json();

    expect(body.jobs.map((j: any) => j.id).sort()).toEqual(["t0-known", "t0-unknown"]);
    expect(r.headers.get("x-cm-relaxed")).toBe("none");
    expect(body.relaxed).toBeUndefined();
  });

  it("opens the softer rung first when the reader set one, and keeps the place", async () => {
    // A reader who set a job type AND a place: the ladder opens the job type first and the place stays. Serving the
    // rows the place was hiding here would be answering a question the reader did not ask, and it is the exact
    // failure the deadline path's own cell pins ("gives way to the softer rung first, and keeps the city").
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const kohima = job("t9-kohima", { title: "Frontend Developer", location: "Kohima, Nagaland, India", country_code: "IN", country: "IN", job_type: "full-time" });
    state.tables.jobs = [KNOWN, UNKNOWN, GEO, OCC, OCC_US, kohima];
    state.tables.jobs_public = state.tables.jobs;

    const r = await ask("&location=Kohima&country_code=IN&country=IN&jobType=contract");
    const body = await r.json();

    expect(r.status, JSON.stringify(body)).toBe(200);
    expect(body.jobs.map((j: any) => j.id)).toEqual(["t9-kohima"]);
    expect(r.headers.get("x-cm-relaxed")).toBe("job_type");
    expect(body.relaxed?.rungs).toEqual(["job_type"]);
  });
});

// Row 543 (28 Dec 2026): "A tier-continuation page promises more and there is nothing more ... while `x-cm-relaxed`
// said none on both, so nothing on the wire said the list had been cut or that it had ended."
//
// The promise itself is not the defect. A short page hands the next rung on, and the probe that promised it is bounded:
// a rung that answers at mint time can be empty by the time it is read, which is a fact about a live corpus and not
// something a page can retract. What a page CAN do is say which of the two it is - the list ended, or a read failed -
// so neither a reader nor a probe has to infer it from an empty array. That is the property this cell holds.
//
// Written over the cold shape the row was found on, and it walks the cursor the page actually minted: a cell that
// skips when there is no cursor would pass without ever reaching the state it claims to test.
describe("row 543: a tier-continuation page that has nothing more says so", () => {
  beforeEach(() => { process.env.TIER_CONTINUATION_ENABLED = "true"; });
  const uuid = (i: number) => `00000000-0000-4000-c000-${String(i).padStart(12, "0")}`;
  const rowAt = (i: number) => new Date(base - i * 60_000).toISOString();

  it("names the end on the wire instead of answering a silent empty page", async () => {
    // The cold key: eight rows answer the reader's filters, and every rung behind them is empty.
    const rows = Array.from({ length: 8 }, (_, i) => job(uuid(i), {
      title: "Sitecore CMS Architect Lead", category: "engineering", location: "Coimbatore, India",
      country_code: "IN", country: "IN", job_type: "contract", posted_at: rowAt(i), created_at: rowAt(i),
    }));
    state.tables.jobs = rows;
    state.tables.jobs_public = [...rows];
    const qs = "&category=engineering&location=Coimbatore&jobType=contract&level=lead";
    // The row's own page size (28 Dec 2026): eight rows is a FULL page here, which is the shape the live responses
    // have. At pageSize 25 the same eight rows are a short page, the mint block probes the rungs, and the cursor
    // carries `place` - a shape the live request never produced, and the one that let this cell pass without reaching
    // the state the row was found in.
    const url = (cursor?: string | null) =>
      `http://localhost/api/jobs/recommended?pageSize=8&page=1${qs}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}&cb=${Math.random()}`;

    const first = await GET(new Request(url(), { headers: { Authorization: "Bearer tok-user-no-answers" } }));
    const pageOne: any = await first.json();
    expect(pageOne.jobs).toHaveLength(8);
    expect(pageOne.hasNextPage).toBe(true);
    // The tier-continuation form the row identified, not the ranked one.
    expect(String(pageOne.nextCursor)).toMatch(/^t1\|/);
    // ...and WHICH form of it: a full page mints no rung, so the cursor carries none. The prefix alone cannot tell a
    // rung cursor from a strict one, so a fixture that mints one passes as the cold key while testing a different page
    // than the row was found on. At pageSize 25 over these eight rows this reds with `place`.
    expect(parseFeedTailCursor(String(pageOne.nextCursor))?.rung ?? null, "the cold shape's cursor carries no rung").toBeNull();
    expect(first.headers.get("x-cm-relaxed")).toBe("none");

    const second = await GET(new Request(url(pageOne.nextCursor), { headers: { Authorization: "Bearer tok-user-no-answers" } }));
    const pageTwo: any = await second.json();
    expect(pageTwo.jobs).toHaveLength(0);
    // The half that was missing live: the wire says the list ended, and which rungs it walked to be sure.
    expect(second.headers.get("x-cm-relaxed"), "an empty continuation page said nothing about why it was empty").not.toBe("none");
    expect(pageTwo.ladder, "an empty continuation page did not name the end").toBe("exhausted");
    expect(pageTwo.ladderRungs?.length, "the end was claimed without naming a rung that was walked").toBeGreaterThan(0);
    // And it is not a failure dressed as an end: an exhausted ladder is every read answering.
    expect(pageTwo.degraded ?? null).toBeNull();
    expect(pageTwo.retryRead ?? null).toBeNull();
  }, 25000);
});

// A page that could not walk the ladder names the budget, not a rung (28 Dec 2026).
//
// Row 279 (route.ts:3881-3887) already reports this state: when the tier budget is spent before the continuation
// decides, it sets `rungReadFailed`, which keeps the list open (`hasNextPage: true`, cursor in hand) and marks the
// answer `degraded: "tail-unavailable"`. So the page was never silent - but it named a RUNG READ that never ran, and
// the field is the only thing a reader (or a probe) has to tell "this rung's read failed" from "this request had no
// budget left to look". Measured before the change: 0 rows, `hasNextPage: true`, cursor kept,
// `degradedRead: "rung"`.
//
// Reaching the state needs the test-only `RECOMMENDED_TIER_BUDGET_MS` override, which overrides what is LEFT of the
// tier budget rather than the deadline the reads use: with the production arithmetic a read slow enough to spend the
// budget also runs into its own cap or floor and answers as a failed read instead.
describe("row: a page that could not walk the ladder names the budget", () => {
  beforeEach(() => { process.env.TIER_CONTINUATION_ENABLED = "true"; });
  afterEach(() => { delete process.env.RECOMMENDED_TIER_BUDGET_MS; });
  const uuid = (i: number) => `00000000-0000-4000-c000-${String(i).padStart(12, "0")}`;
  const rowAt = (i: number) => new Date(base - i * 60_000).toISOString();
  const qs = "&category=engineering&location=Coimbatore&jobType=contract&level=lead";
  // A full page (8 of 8), so page one mints no rung and its cursor is a strict continuation - the shape the live
  // responses have.
  const url = (cursor?: string | null, pageSize = 8) =>
    `http://localhost:3000/api/jobs/recommended?pageSize=${pageSize}&page=1${qs}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}&cb=${Math.random()}`;
  const rows = (n = 8) => Array.from({ length: n }, (_, i) => job(uuid(i), {
    title: "Sitecore CMS Architect Lead", category: "engineering", location: "Coimbatore, India",
    country_code: "IN", country: "IN", job_type: "contract", posted_at: rowAt(i), created_at: rowAt(i),
  }));
  const walk = async (pageSize = 8, n = 8) => {
    state.tables.jobs = rows(n);
    state.tables.jobs_public = [...rows(n)];
    const first = await GET(new Request(url(null, pageSize), { headers: { Authorization: "Bearer tok-user-no-answers" } }));
    const pageOne: any = await first.json();
    const second = await GET(new Request(url(pageOne.nextCursor, pageSize), { headers: { Authorization: "Bearer tok-user-no-answers" } }));
    return { pageOne, pageTwo: await second.json() };
  };

  it("names the budget when the budget is why nothing was read", async () => {
    process.env.RECOMMENDED_TIER_BUDGET_MS = "0";
    const { pageOne, pageTwo } = await walk();
    expect(pageOne.jobs).toHaveLength(8);
    expect(pageTwo.jobs).toHaveLength(0);
    // Row 279's job is untouched: the list stays open and the cursor stays in hand.
    expect(pageTwo.degraded).toBe("tail-unavailable");
    expect(pageTwo.hasNextPage).toBe(true);
    expect(pageTwo.nextCursor).toBe(pageOne.nextCursor);
    // And the field names what actually happened. Before this change it said "rung" - a read that never ran.
    expect(pageTwo.degradedRead, "a page that could not look named a read that never ran").toBe("budget");
    expect(pageTwo.retryRead).toBe("budget");
    // Nothing was walked, so nothing may claim the ladder was walked to its end.
    expect(pageTwo.ladder ?? null).toBeNull();
  }, 25000);

  it("and a rung read that really did fail still says rung", async () => {
    // The other side of the same field, staged through the ladder's own seam: page one hands on a rung, and the rung
    // read does not answer. The two states must not collapse into each other - that is the whole value of the field.
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const strict = [uuid(1), uuid(2)].map((id, i) => job(id, {
      title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN",
      posted_at: at(i), created_at: at(i),
    }));
    const design = [uuid(3), uuid(4)].map((id, i) => job(id, {
      title: "Designer", category: "design", location: "Bengaluru, India", country_code: "IN", country: "IN",
      posted_at: at(10 + i), created_at: at(10 + i),
    }));
    state.tables.jobs = [...strict, ...design];
    state.tables.jobs_public = state.tables.jobs;
    const base_ = "http://localhost/api/jobs/recommended?pageSize=50&page=1&category=engineering";
    const first: any = await (await GET(new Request(base_, { headers: { Authorization: "Bearer tok-free" } }))).json();
    expect(parseFeedTailCursor(String(first.nextCursor))?.rung).toBe("category");
    ladderTail.fail = true;
    let failed: any;
    try {
      failed = await (await GET(new Request(`${base_}&cursor=${encodeURIComponent(first.nextCursor)}`, { headers: { Authorization: "Bearer tok-free" } }))).json();
    } finally {
      ladderTail.fail = false;
    }
    expect(ladderTail.calls, "the rung read this case is about was never reached").toBeGreaterThan(0);
    expect(failed.degraded).toBe("tail-unavailable");
    expect(failed.degradedRead, "a failed rung read was reported as a budget skip").toBe("rung");
    expect(failed.retryRead).toBe("rung");
  }, 25000);

  it("a ladder that WAS walked and found nothing still names the end, and is not degraded", async () => {
    // The guard: the corrected name may not swallow the real end.
    const { pageTwo } = await walk();
    expect(pageTwo.jobs).toHaveLength(0);
    expect(pageTwo.ladder).toBe("exhausted");
    expect(pageTwo.ladderRungs?.length).toBeGreaterThan(0);
    expect(pageTwo.degraded ?? null).toBeNull();
    expect(pageTwo.degradedRead ?? null).toBeNull();
  }, 25000);
});

// Row 543 (28 Dec 2026): the rung probe's outcome, in one word, on the same footing as `cheap` and `poolshape`.
// The guard that hands a rung on after a short page is unfalsifiable from outside without this: a rung promised
// because the probe found a row and a rung promised because the probe never answered leave the same page and the
// same cursor, which is how the row was closed on a green card while it was still reproducing. And the probe's
// budget is not the small one everyone assumed: `withQueryBudget` checks its floor before its cap, so a spent
// budget REFUSES the read (it is never issued), and a budget with room gives the probe the whole remaining tier
// budget up to 2500 ms. `refused` and `cut-off` are therefore different facts about the corpus, and `not-run` is
// a third.
describe("row 543: the rung probe names its outcome instead of leaving it to be inferred", () => {
  beforeEach(() => { process.env.TIER_CONTINUATION_ENABLED = "true"; });
  const rowAt = (i: number) => new Date(base - i * 60_000).toISOString();
  const uuid = (i: number) => `00000000-0000-4000-a000-${String(i).padStart(12, "0")}`;
  const inIndia = { location: "Bengaluru, India", country_code: "IN", country: "IN" };
  const strictRows = (n: number) =>
    Array.from({ length: n }, (_, i) => job(uuid(i), { title: "Frontend Developer", ...inIndia, posted_at: rowAt(i), created_at: rowAt(i) }));
  const otherCategory = (n: number) =>
    Array.from({ length: n }, (_, i) => job(uuid(100 + i), { title: "Account Executive", category: "sales", ...inIndia, posted_at: rowAt(100 + i), created_at: rowAt(100 + i) }));
  const marks = (r: Response) => r.headers.get("Server-Timing") || "";
  const probeMark = (r: Response) => (marks(r).match(/rungprobe;dur=\d+;desc="[^"]*"/) || [null])[0];
  const read = async (qs: string, cursor?: string | null) => {
    const url = `http://localhost/api/jobs/recommended?pageSize=25&page=1${qs}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await GET(new Request(url, { headers: { Authorization: "Bearer tok-free" } }));
    return { res, body: await res.json() };
  };

  it("a probe that answered with a row says answered, and names the rung and what was left", async () => {
    state.tables.jobs = [...strictRows(10), ...otherCategory(5)];
    state.tables.jobs_public = [...state.tables.jobs];
    const { res, body } = await read("&category=engineering");
    // A short page one mints the category rung, so the guard asks the probe about it.
    expect(body.jobs).toHaveLength(10);
    const mark = probeMark(res);
    expect(mark, "the page handed a rung on and said nothing about the probe").toBeTruthy();
    expect(mark).toContain("state=answered");
    expect(mark).toContain("rung=category");
    // What the probe was given and what was left when it was asked for: the two numbers row 543 needs.
    expect(mark).toMatch(/left=-?\d+/);
    expect(mark).toMatch(/budget=\d+/);
  });

  it("a probe that answered with nothing says answered-empty, and the rung is not promised", async () => {
    state.tables.jobs = strictRows(10);
    state.tables.jobs_public = [...state.tables.jobs];
    const { res, body } = await read("&category=engineering");
    expect(body.jobs).toHaveLength(10);
    const mark = probeMark(res);
    expect(mark).toContain("state=answered-empty");
    // The half that makes it safe to pass a rung over: the probe really did look.
    expect(mark).not.toContain("state=cut-off");
    expect(body.nextCursor ?? null, "a rung with nothing in it was still promised").toBeNull();
  });

  it("a short page the guard does not ask about says not-run and why, which is not a probe that could not answer", async () => {
    // The state that reads as silence today: a page came up short and the probe was not asked. It is named with its
    // reason, so "the probe was never in play" cannot be mistaken for "the probe was tried and could not answer".
    state.tables.jobs = [...strictRows(30), ...otherCategory(5)];
    state.tables.jobs_public = [...state.tables.jobs];
    const { res, body } = await read("&category=engineering");
    expect(body.jobs).toHaveLength(25);
    const mark = probeMark(res);
    expect(mark, "a short page said nothing about the probe").toBeTruthy();
    expect(mark).toContain("state=not-run");
    expect(mark).toContain("because=full-page");
    expect(mark).not.toContain("state=answered");
  });

  it("a probe the budget refuses says refused, never cut-off: the read was never issued", async () => {
    // The probe's own budget, measured: `withQueryBudget` checks its floor before its cap, and the probe passes no
    // floor, so a spent tier budget refuses the read outright - it is never sent. That is a different fact about the
    // corpus from a read that was sent and lost its race, and until now the two were the same silence.
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "2000";
    state.slowJobsQueryNo = 1;
    state.slowMs = 1000;
    try {
      state.tables.jobs = [...strictRows(10), ...otherCategory(5)];
      state.tables.jobs_public = [...state.tables.jobs];
      const { res, body } = await read("&category=engineering");
      expect(body.jobs).toHaveLength(10);
      const mark = probeMark(res);
      expect(mark, "the page said nothing about the probe").toBeTruthy();
      expect(mark).toContain("state=refused");
      expect(mark).not.toContain("state=cut-off");
      expect(mark).toMatch(/left=-\d+/);
    } finally {
      delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
      state.slowJobsQueryNo = 0;
      state.slowMs = 0;
    }
  });
});

// The live walk on 2 Jan 2027 (guest, yearsBands=0-1&countryCode=IN, 25 pages followed by nextCursor) served page one's
// rows again on pages 18, 20, 23 and 25. Each of those pages carried x-cm-degraded: continuation-timeout and handed back
// the cursor it arrived with; 593 rows served, 493 distinct, 100 repeats. The pool read had answered - only the read past
// the reader's anchor had not - and the page was composed from the pool's head instead of from below the anchor.
describe("a strict continuation that does not answer serves no row the reader already has", () => {
  it("walks the tail with one page's terminal read failing, serves no id twice, and retries the same position", async () => {
    // On: the branch this case is about lives inside the tier-continuation guard, and "false" in this file means off.
    process.env.TIER_CONTINUATION_ENABLED = "true";
    process.env.RECOMMENDED_QUERY_BUDGET_MS = "9000";
    const at = (i: number) => new Date(base - i * 60_000).toISOString();
    const pool = Array.from({ length: 120 }, (_, i) =>
      job(UID(100 + i), { title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", posted_at: at(i), created_at: at(i) }));
    state.tables = {
      jobs: pool,
      jobs_public: pool,
      subscriptions: [],
      user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }],
    } as any;
    const url = "http://localhost/api/jobs/recommended?pageSize=25&page=1&category=engineering";
    const served: string[] = [];
    let cursor: string | null = null;
    let pagesServed = 0;
    let failedPage: any = null;
    for (let page = 1; page <= 10; page++) {
      const before: string[] = served.slice();
      if (page === 3) {
        // The page's own continuation read is made not to answer, and its retry fails - the seam the route's
        // continuation-timeout branch is written against (the same one the "continuation-timeout page" cells use).
        // `ladderTail.fail` cannot reach that branch from here: readLadderTail is not called at all on a pool-paginated
        // cursor page (measured: calls === 0 on this fixture), so a case that used it failed a read the route never
        // makes and then read the untouched page as a defect. It was the harness, not the guard.
        state.jobQueries = 0;
        state.hangJobsQueryNo = 2;
        state.failJobsQueryNo = 3;
      }
      let res: Response;
      let body: any;
      try {
        res = await GET(new Request(`${url}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { headers: { Authorization: "Bearer tok-free" } }));
        body = await res.json();
      } finally {
        if (page === 3) {
          state.hangJobsQueryNo = 0;
          state.failJobsQueryNo = 0;
        }
      }
      const got: string[] = (body.jobs || []).map((j: any) => j.id);
      if (page === 3) failedPage = { got, prior: before, status: res.status, degraded: body.degraded, reason: body.degradedReason, hasNextPage: body.hasNextPage };
      if (got.length > 0) pagesServed += 1;
      served.push(...got);
      // A page that did not answer hands back no position: the client's retry is the same request, which is what this
      // loop does by keeping the cursor it already had.
      if (body.nextCursor) cursor = body.nextCursor;
      else if (page !== 3) break;
    }
    delete process.env.RECOMMENDED_QUERY_BUDGET_MS;
    // The page this case is about did answer, and said a read had not: otherwise the walk below proves nothing.
    expect(failedPage).not.toBeNull();
    expect(failedPage.status).toBe(503);
    expect(failedPage.reason).toBe("continuation-timeout");
    // The defect this pins: that page was the pool's head again, the rows the reader already had.
    expect(failedPage.got).toEqual([]);
    // And across the whole walk, no row is served twice.
    expect(served.filter((id, i) => served.indexOf(id) !== i)).toEqual([]);
    expect(pagesServed).toBeGreaterThan(2);
  }, 20000);
});
