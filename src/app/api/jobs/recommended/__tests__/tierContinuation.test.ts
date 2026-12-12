// Row 71 tier continuation wired into /api/jobs/recommended behind TIER_CONTINUATION_ENABLED (default off).
// Mocked Supabase only (same evaluation approach as route.test.ts); never a real database.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, jobQueries: 0, failJobsQueryNo: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    const run = () => {
      if (table.startsWith("jobs")) {
        state.jobQueries += 1;
        if (state.failJobsQueryNo === state.jobQueries) return { data: null, error: { message: "injected tier failure" } };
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
    auth: { getUser: async (t: string) => (t === "tok-free" ? { data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
});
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
  delete process.env.TIER_CONTINUATION_ENABLED;
  state.jobQueries = 0;
  state.failJobsQueryNo = 0;
  const jobs = [KNOWN, UNKNOWN, GEO, OCC, OCC_US];
  state.tables = {
    jobs, jobs_public: jobs, subscriptions: [],
    user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }],
  };
});
afterEach(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

describe("explicit off", () => {
  // Owner, 11 Dec: the ladder is ON by default (see tierContinuationEnabled in lib/jobs/feedLadder.ts); these are the
  // only values that switch it off, so one env change turns it off tonight without a revert. Main's older version of
  // this block asserted the opposite default ("unset or false"), which this branch deliberately replaced.
  it("an explicit off value: strict pool only, one pool query, no new field", async () => {
    for (const v of ["false", "0", "off", "OFF", "disabled"]) {
      process.env.TIER_CONTINUATION_ENABLED = v;
      state.jobQueries = 0;
      const { status, body } = await call();
      expect(status).toBe(200);
      expect(ids(body).sort()).toEqual(["t0-known", "t0-unknown"]);
      expect(body.totalCount).toBeNull(); // FEED_NO_COUNT: rows below carry the claim, no total is reported
      expect(state.jobQueries).toBe(1);
      // The paging contract (QA live, 11 Dec): hasNextPage is present and boolean on every path, so the feed page can
      // read it as evidence instead of getting undefined. Nothing else is added when the flag is off.
      expect(Object.keys(body)).toEqual(["jobs", "totalCount", "hasNextPage", "personalized", "isPro", "page", "pageSize"]);
      expect(typeof body.hasNextPage).toBe("boolean");
      for (const j of body.jobs) expect(j).not.toHaveProperty("tierProvenance");
    }
  });
});

describe("default on", () => {
  it("an unset flag leaves the ladder enabled", async () => {
    delete process.env.TIER_CONTINUATION_ENABLED;
    const { status, body } = await call("&jobType=contract");
    expect(status).toBe(200);
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.relaxed).toEqual(expect.arrayContaining(["job_type"]));
  });
});

describe("flag on", () => {
  beforeEach(() => { process.env.TIER_CONTINUATION_ENABLED = "true"; });

  it("continues past the exhausted strict pool into the declared tiers, one filter each, with provenance, in order", async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    // Owner, 11 Dec: the ladder lightens the filters instead of ending the list. Country is never relaxed (QA,
    // 11 Dec: a relaxed page could show a job he cannot take), so with no optional filter on this request the only
    // rung is the category/role gate: strict, then +role.
    expect(state.jobQueries).toBe(2);
    const prov = body.jobs.map((j: any) => [j.id, j.tierProvenance.tier, j.tierProvenance.relaxations]);
    expect(prov.slice(0, 2).map((p: any) => p[1])).toEqual([0, 0]);
    expect(prov.slice(2)).toEqual([["t2-in-sales", 1, ["role"]]]);
    expect(body.relaxed).toEqual(["category"]); // "role" in the contract is the category/role gate
    expect(ids(body)).not.toContain("t1-us-frontend");
    expect(ids(body)).not.toContain("t2-us-sales");
    expect(body.totalCount).toBeNull(); // FEED_NO_COUNT: rows carry the claim
  });

  it("country is never relaxed: an explicit country filter ends the list rather than widening it", async () => {
    const WW = job("t7-ww-frontend", { title: "Frontend Developer", location: "Remote", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide", country_code: "US", country: "US" });
    const ONSITE = job("t7-onsite-frontend", { title: "Frontend Developer", location: "London, UK", country_code: "GB", country: "GB" });
    state.tables.jobs = [...state.tables.jobs, WW, ONSITE];
    state.tables.jobs_public = state.tables.jobs;
    const { body } = await call("&country_code=IN");
    // Owner 9 Dec, still in force as the LAST rung (11 Dec): a worldwide-remote row widens in, an on-site foreign
    // row never does.
    // QA, 11 Dec: the country rung is gone from both routes. A worldwide-remote row must not widen in either - the
    // reader asked for one country, and a job outside it is not a better answer than a short page.
    for (const j of body.jobs) expect(j.tierProvenance.relaxations).not.toContain("other_countries");
    expect(body.relaxed ?? []).not.toContain("other_countries");
    expect(ids(body)).not.toContain("t7-onsite-frontend");
    expect(ids(body)).not.toContain("t1-us-frontend");
    expect(ids(body)).not.toContain("t2-us-sales");
  });

  // The one that matters: the strict filters match nothing and the ladder is what fills the page. It fails when the
  // ladder is off (0 jobs, no `relaxed`), so it cannot pass by accident.
  it("strict filters return nothing: the ladder fills the page and the response names the rung", async () => {
    const on = await call("&jobType=contract");
    expect(ids(on.body).length).toBeGreaterThan(0);
    expect(on.body.relaxed).toEqual(expect.arrayContaining(["job_type"]));

    process.env.TIER_CONTINUATION_ENABLED = "false";
    const off = await call("&jobType=contract");
    expect(ids(off.body)).toEqual([]);
    expect(off.body.relaxed).toBeUndefined();
  });

  it("paging spans tiers with no duplicates or gaps", async () => {
    const all = ids((await call()).body);
    const pages: string[] = [];
    for (let p = 1; p <= 3; p++) pages.push(...ids((await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=2&page=${p}`, { headers: { Authorization: "Bearer tok-free" } })).then((r) => r.json()))));
    expect(pages).toEqual(all);
  });

  it("a failed widened-tier query serves the strict pool instead of failing", async () => {
    state.failJobsQueryNo = 2;
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(ids(body).sort()).toEqual(["t0-known", "t0-unknown"]);
    for (const j of body.jobs) expect(j.tierProvenance).toEqual({ tier: 0, relaxations: [] });
  });
});

describe("row 50: unknown requirements pass unchanged", () => {
  it("the unknown twin is shown with the same score and treatment as the known twin, and no label", async () => {
    for (const flag of [undefined, "true"]) {
      if (flag) process.env.TIER_CONTINUATION_ENABLED = flag; else delete process.env.TIER_CONTINUATION_ENABLED;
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
    for (const flag of [undefined, "true"]) {
      if (flag) process.env.TIER_CONTINUATION_ENABLED = flag; else delete process.env.TIER_CONTINUATION_ENABLED;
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
