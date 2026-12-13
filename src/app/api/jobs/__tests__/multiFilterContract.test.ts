// Multi-select Job Type and Work Model through the REAL handlers (Next /api/jobs/search, /api/jobs/recommended,
// the routed Netlify jobs-search function) and the real getLiveJobs request serialization and direct/category-
// fallback queries. Only Supabase is faked; `.or()`/`.ilike()` evaluate PostgREST logic trees with SQL NULLs.
// Expected sets come from plain predicates written here, not from the shared helper under test.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";
import { TRUSTED_CITIES } from "@/lib/geo/cities";
import { matchesJobTypeFilter, matchesWorkModelFilter } from "@/lib/jobs/jobFilters";
import { __setFeedNoCountForTests, feedNoCountEnabled } from "@/lib/jobs/feedNoCount";
afterEach(() => __setFeedNoCountForTests(null));

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
}));

vi.mock("@supabase/supabase-js", async () => {
  const { matchesPostgrestOr: orMatch } = await import("@/lib/jobs/__tests__/postgrestLogicTree");
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    const run = () => {
      let data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      data = [...data].sort((a, b) => {
        for (const o of orders) {
          if (a[o.col] === b[o.col]) continue;
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      const count = data.length;
      if (range) data = data.slice(range[0], range[1] + 1);
      else if (limit !== null) data = data.slice(0, limit);
      return { data, count, error: null };
    };
    const b: any = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
          if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
          if (prop === "neq") return (c: string, v: unknown) => (preds.push((r) => r[c] !== v), b);
          if (prop === "in") return (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), b);
          if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
          if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
          if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => orMatch(`${c}.ilike.${p}`, r)), b);
          if (prop === "or") return (expr: string) => (preds.push((r) => orMatch(expr, r)), b);
          if (prop === "not") return (c: string, op: string, v: any) => (preds.push((r) => orMatch(`${c}.not.${op}.${v}`, r)), b);
          if (prop === "is") return (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), b);
          if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
          if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
          if (prop === "limit") return (n: number) => ((limit = n), b);
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
          return () => b; // select, textSearch, etc.
        },
      }
    );
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        const user = state.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  (globalThis as any).__fakeSupabase = client;
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const day = (n: number) => new Date(Date.UTC(2026, 10, 18 - n)).toISOString();
type Row = { title: string; job_type: string | null; remote: boolean | null; location: string; remote_scope: string | null; category?: string };
const job = (i: number, r: Row) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  company: `Company ${i}`,
  companies: { name: `Company ${i}`, logo_url: null },
  company_id: `co_${i}`,
  category: "engineering",
  country_code: "US",
  verified: true,
  posted_at: day(i),
  created_at: day(i),
  salary_min: 100000,
  salary_max: 150000,
  currency: "USD",
  salary_period: "year",
  salary_text: "$100k - $150k",
  apply_url: `https://careers.example.com/apply/${i}`,
  description: "Listed requirements",
  skills: ["TypeScript"],
  status: "active",
  is_active: true,
  ...r,
});
const JOBS = [
  job(1, { title: "Senior Backend Engineer", job_type: "full-time", remote: true, location: "Remote", remote_scope: "worldwide" }),
  job(2, { title: "Frontend Engineer", job_type: "contract", remote: false, location: "Austin, TX (Hybrid)", remote_scope: "hybrid" }),
  job(3, { title: "Data Engineer", job_type: "part-time", remote: false, location: "Austin, TX", remote_scope: "onsite" }),
  job(4, { title: "Engineering Intern", job_type: "internship", remote: true, location: "Remote", remote_scope: null }),
  job(5, { title: "Platform Engineer", job_type: null, remote: false, location: "Berlin (Hybrid)", remote_scope: "hybrid" }),
  job(6, { title: "Senior Product Designer", job_type: "full_time", remote: false, location: "Austin, TX", remote_scope: null, category: "design" }),
  job(7, { title: "Site Reliability Engineer", job_type: "contractor", remote: true, location: "Remote - US", remote_scope: null }),
  job(8, { title: "Senior Hybrid Engineer", job_type: "full-time", remote: false, location: "Austin, TX", remote_scope: "hybrid" }),
  job(9, { title: "QA Engineer", job_type: "contract", remote: null, location: "Austin, TX", remote_scope: null }),
];

// Independent oracle (SQL semantics: NULL job_type / NULL remote never satisfy a predicate on that column).
const oracleType = (sel: string) => (j: (typeof JOBS)[number]) => {
  const t = (j.job_type || "").toLowerCase();
  return !!j.job_type && sel.split(",").some((s) => {
    const k = s.trim().toLowerCase();
    return t.includes(k.includes("full") ? "full" : k.includes("contract") ? "contract" : k.includes("part") ? "part" : k.includes("intern") ? "intern" : k);
  });
};
const oracleWork = (sel: string) => (j: (typeof JOBS)[number]) => {
  const loc = j.location.toLowerCase();
  // Same precedence as the card label: Hybrid / On-site signals win over the remote flag, so a job is only listed
  // under the mode its card shows (no Hybrid-labelled result under Remote or On-site).
  const hybrid = loc.includes("hybrid") || j.remote_scope === "hybrid";
  const scope = j.remote_scope || "";
  return sel.split(",").some((s) => {
    const k = s.trim().toLowerCase();
    if (k === "remote") return (j.remote === true || loc.includes("remote")) && !hybrid && !["onsite", "on-site", "on_site"].includes(scope);
    if (k === "hybrid") return hybrid;
    if (k === "onsite") return (j.remote === false || loc.includes("onsite")) && !hybrid && !["remote", "worldwide", "any"].includes(scope);
    return false;
  });
};
const titlesWhere = (...ps: Array<(j: (typeof JOBS)[number]) => boolean>) =>
  JOBS.filter((j) => ps.every((p) => p(j))).map((j) => j.title).sort();

let nextSearch: (r: Request) => Promise<Response>;
let nextRecommended: (r: Request) => Promise<Response>;
let netlifySearch: (e: any) => Promise<any>;
const originalFetch = globalThis.fetch;
const fetched: string[] = [];

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  // This file pins the STRICT contract: these filters return exactly the rows that satisfy them, and the count equals
  // that set. The relaxation ladder (owner, 13 Dec) fills a short page with rows that relaxed one filter, which is the
  // opposite claim, so it is off here. The ladder's own row behaviour is pinned with the flag on in
  // recommended/__tests__/tierContinuation.test.ts ("continues past the exhausted strict pool into the declared
  // tiers"), and its rung order and flag parsing in src/lib/jobs/__tests__/relaxationLadder.test.ts.
  process.env.TIER_CONTINUATION_ENABLED = "false";
  nextSearch = (await import("@/app/api/jobs/search/route")).GET;
  nextRecommended = (await import("@/app/api/jobs/recommended/route")).GET;
  netlifySearch = (await import("../../../../../netlify/functions/jobs-search")).handler as any;
}, 60000);

beforeEach(() => {
  state.users = {
    "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} },
    "tok-pro": { id: "u_pro", email: "pro@example.com", user_metadata: {} },
  };
  state.tables = {
    jobs: JOBS.map((j) => ({ ...j })),
    jobs_public: JOBS.map((j) => ({ ...j })),
    subscriptions: [
      {
        user_id: "u_pro",
        status: "active",
        plan_id: "monthly",
        current_period_end: new Date(Date.now() + 10 * 864e5).toISOString(),
        grace_period_end: null,
        created_at: new Date().toISOString(),
      },
    ],
  };
  fetched.length = 0;
  (globalThis as any).__mockSupabaseClient = (globalThis as any).__fakeSupabase;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetched.push(url);
    if (url.includes("/api/jobs/recommended")) return nextRecommended(new Request(url, init));
    if (url.includes("/api/jobs/search")) return nextSearch(new Request(url, init));
    return originalFetch(input, init);
  }) as any;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete (globalThis as any).__mockSupabaseClient;
});

const auth = (token?: string): RequestInit => ({ headers: token ? { Authorization: `Bearer ${token}` } : ({} as Record<string, string>) });
async function viaNext(qs: string, token?: string) {
  const res = await nextSearch(new Request(`http://localhost/api/jobs/search?${qs}&pageSize=50`, auth(token)));
  expect(res.status).toBe(200);
  return res.json();
}
async function viaRecommended(qs: string, token?: string) {
  const res = await nextRecommended(new Request(`http://localhost/api/jobs/recommended?${qs}&pageSize=50`, auth(token)));
  expect(res.status).toBe(200);
  return res.json();
}
async function viaNetlify(qs: string, token?: string) {
  const res = await netlifySearch({
    httpMethod: "GET",
    path: "/api/jobs/search",
    queryStringParameters: Object.fromEntries(new URLSearchParams(`${qs}&pageSize=50`)),
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body);
}
const titles = (body: any) => (body.jobs as any[]).map((j) => j.title).sort();
const ALL = JOBS.map((j) => j.title).sort();
const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();

describe("Job Type: OR within the dimension on every server path", () => {
  // The UI serializes multi-select as "full-time, contract" (comma + space).
  const SEL = "full-time, contract";
  const expected = titlesWhere(oracleType(SEL));

  it("Full-time + Contract returns both types (search, Netlify, recommended; guest/Free/Pro)", async () => {
    expect(expected).toEqual(
      ["Frontend Engineer", "QA Engineer", "Senior Backend Engineer", "Senior Hybrid Engineer", "Senior Product Designer", "Site Reliability Engineer"].sort()
    );
    for (const token of [undefined, "tok-free", "tok-pro"]) {
      expect(titles(await viaNext(qs({ jobType: SEL }), token)), `search ${token}`).toEqual(expected);
      expect(titles(await viaNetlify(qs({ jobType: SEL }), token)), `netlify ${token}`).toEqual(expected);
      expect(titles(await viaRecommended(qs({ jobType: SEL }), token)), `recommended ${token}`).toEqual(expected);
    }
  });

  it("single selections, aliases, case/spacing keep their old meaning; NULL job_type never matches", async () => {
    const cases: Array<[string, string[]]> = [
      ["full-time", ["Senior Backend Engineer", "Senior Hybrid Engineer", "Senior Product Designer"]],
      ["contract", ["Frontend Engineer", "QA Engineer", "Site Reliability Engineer"]],
      ["part-time", ["Data Engineer"]],
      ["internship", ["Engineering Intern"]],
      ["  FULL-TIME ,CONTRACT  ", expected],
      ["Full Time", ["Senior Backend Engineer", "Senior Hybrid Engineer", "Senior Product Designer"]],
      ["full-time,full-time", ["Senior Backend Engineer", "Senior Hybrid Engineer", "Senior Product Designer"]],
      ["contractor", ["Site Reliability Engineer"].concat(["Frontend Engineer", "QA Engineer"])],
      ["full-time,contract,part-time,internship", ALL.filter((t) => t !== "Platform Engineer")],
    ];
    for (const [sel, want] of cases) {
      expect(titles(await viaNext(qs({ jobType: sel }))), sel).toEqual([...want].sort());
      expect(titles(await viaRecommended(qs({ jobType: sel }))), `rec ${sel}`).toEqual([...want].sort());
    }
    expect(titles(await viaNext(qs({ jobType: "all" })))).toEqual(ALL);
    expect(titles(await viaNext(qs({ jobType: "" })))).toEqual(ALL);
  });

  it("injected values cannot widen or break the clause", async () => {
    const clean = titles(await viaNext(qs({ jobType: "contract" })));
    expect(titles(await viaNext(qs({ jobType: "contract,),or(id.gt.0" })))).toEqual(clean);
    expect(titles(await viaNext(qs({ jobType: "contract,%" })))).toEqual(clean);
  });
});

describe("Work Model: OR within the dimension (server logic preserved)", () => {
  it("Remote + Hybrid includes Hybrid jobs with remote=false; remoteOnly is what excludes them", async () => {
    const want = titlesWhere(oracleWork("remote,hybrid"));
    expect(want).toEqual(expect.arrayContaining(["Frontend Engineer", "Platform Engineer", "Senior Hybrid Engineer"]));
    for (const via of [viaNext, viaNetlify, viaRecommended]) {
      expect(titles(await via(qs({ workModel: "remote, hybrid" })))).toEqual(want);
      // The old page sent remoteOnly=true with this selection: that is the restriction that hid Hybrid jobs.
      const strict = titles(await via(qs({ workModel: "remote, hybrid", remoteOnly: "true" })));
      expect(strict).not.toContain("Frontend Engineer");
    }
  });

  it("all work modes includes Onsite; NULL remote with no keyword stays excluded as before", async () => {
    const got = titles(await viaNext(qs({ workModel: "remote, hybrid, onsite" })));
    expect(got).toEqual(titlesWhere(oracleWork("remote,hybrid,onsite")));
    expect(got).toEqual(expect.arrayContaining(["Data Engineer", "Senior Product Designer"]));
    expect(got).not.toContain("QA Engineer");
    expect(titles(await viaNext(qs({ workModel: "onsite" })))).toEqual(titlesWhere(oracleWork("onsite")));
    expect(titles(await viaNext(qs({ workModel: "Remote" })))).toEqual(titlesWhere(oracleWork("remote")));
    expect(titles(await viaNext(qs({ workModel: "all" })))).toEqual(ALL);
  });
});

describe("AND across dimensions = intersection of each dimension alone", () => {
  const combos: Array<Record<string, string>> = [
    { category: "design" },
    { location: "Austin" },
    { level: "senior" },
    { level: "entry,senior" },
  ];
  for (const other of combos) {
    it(`Job Type + Work Model + ${JSON.stringify(other)}`, async () => {
      for (const via of [viaNext, viaNetlify, viaRecommended]) {
        const alone = new Set(titles(await via(qs(other))));
        const jt = new Set(titles(await via(qs({ jobType: "full-time, contract" }))));
        const wm = new Set(titles(await via(qs({ workModel: "remote, hybrid" }))));
        const both = titles(await via(qs({ ...other, jobType: "full-time, contract", workModel: "remote, hybrid" })));
        expect(both).toEqual(Array.from(alone).filter((t) => jt.has(t) && wm.has(t)).sort());
      }
    });
  }
});

describe("API counts and the page's card filter agree", () => {
  for (const [label, flag] of [["default", null], ["flag off", false]] as const) {
  it(`every returned card survives the page's secondary filter, and totalCount equals the filtered set (${label})`, async () => {
    __setFeedNoCountForTests(flag);
    for (const [jobType, workModel] of [["full-time, contract", "remote, hybrid"], ["contract", ""], ["part-time", "onsite"], ["", "remote, hybrid, onsite"]]) {
      for (const via of [viaNext, viaRecommended]) {
        const body = await via(qs({ jobType, workModel }));
        const want = titlesWhere(...(jobType ? [oracleType(jobType)] : []), ...(workModel ? [oracleWork(workModel)] : []));
        expect(titles(body), `${jobType}|${workModel}`).toEqual(want);
        expect(body.totalCount, `${jobType}|${workModel}`).toBe(feedNoCountEnabled() ? null : want.length);
        const visible = (body.jobs as any[]).filter((j) => matchesJobTypeFilter(j.type, jobType) && matchesWorkModelFilter(j, workModel));
        expect(visible.length, `${jobType}|${workModel} cards`).toBe(body.jobs.length);
      }
    }
  });
}
});

describe("getLiveJobs: real request serialization and direct queries", () => {
  for (const [label, flag] of [["default", null], ["flag off", false]] as const) {
  it(`search and recommended requests carry the multi-select unchanged and return both types (${label})`, async () => {
    __setFeedNoCountForTests(flag);
    const opts = { jobType: "full-time, contract", workModel: "remote, hybrid", pageSize: 50, baseUrl: "http://localhost" };
    const want = titlesWhere(oracleType(opts.jobType), oracleWork(opts.workModel));
    const viaSearch = await getLiveJobs({ ...opts, sortBy: "newest" });
    const viaRec = await getLiveJobs({ ...opts, sortBy: "match" });
    const [searchUrl, recUrl] = fetched.map((u) => new URL(u));
    expect(searchUrl.pathname).toBe("/api/jobs/search");
    expect(recUrl.pathname).toBe("/api/jobs/recommended");
    for (const u of [searchUrl, recUrl]) {
      expect(u.searchParams.get("jobType")).toBe("full-time, contract");
      expect(u.searchParams.get("workModel")).toBe("remote, hybrid");
      expect(u.searchParams.has("remoteOnly")).toBe(false);
    }
    expect(viaSearch.jobs.map((j) => j.title).sort()).toEqual(want);
    expect(viaRec.jobs.map((j) => j.title).sort()).toEqual(want);
    expect(viaSearch.totalCount).toBe(feedNoCountEnabled() ? null : want.length);
  });
}

  it("direct jobs_public query (no server) ORs Job Type and keeps the card types filterable", async () => {
    const res = await getLiveJobs({ jobType: "full-time, contract", workModel: "remote, hybrid", pageSize: 50 });
    expect(fetched).toEqual([]);
    const want = titlesWhere(oracleType("full-time, contract"), oracleWork("remote, hybrid"));
    expect(res.jobs.map((j) => j.title).sort()).toEqual(want);
    expect(res.jobs.every((j) => matchesJobTypeFilter(j.type, "full-time, contract"))).toBe(true);
  });

  it("category fallback ORs Job Type and applies Work Model like the main query", async () => {
    const res = await getLiveJobs({
      sortBy: "match",
      pageSize: 50,
      jobType: "full-time, contract",
      workModel: "remote, hybrid",
      candidate: { skills: ["zzyzxlang"], titles: ["Zzyzx Wrangler"] } as any,
      preferences: { roles: ["Zzyzx Wrangler"], categories: ["engineering"] } as any,
    });
    const want = titlesWhere((j) => (j.category ?? "engineering") === "engineering", oracleType("full-time, contract"), oracleWork("remote, hybrid"));
    expect(res.jobs.map((j) => j.title).sort()).toEqual(want);
  });
});

describe("RECOMMENDED_FILTERED_DB_PAGING: explicit filters page in the database", () => {
  const FT_HYBRID = "jobType=full-time&workModel=hybrid";
  const want = titlesWhere(oracleType("full-time"), oracleWork("hybrid"));
  afterEach(() => { delete process.env.RECOMMENDED_FILTERED_DB_PAGING; });
  async function page(p: number, size: number, token?: string, extra = "") {
    const res = await nextRecommended(new Request(`http://localhost/api/jobs/recommended?${FT_HYBRID}${extra}&page=${p}&pageSize=${size}`, auth(token)));
    expect(res.status).toBe(200);
    return res.json();
  }
  for (const [label, flag] of [["default", null], ["flag off", false]] as const) {
  it(`full-time + hybrid returns real rows with a real total on guest, Free and Pro (${label})`, async () => {
    __setFeedNoCountForTests(flag);
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
    expect(want.length).toBeGreaterThan(0);
    for (const token of [undefined, "tok-free", "tok-pro"]) {
      const body = await page(1, 50, token);
      expect(titles(body), String(token)).toEqual(want);
      if (feedNoCountEnabled()) expect(body.totalCount, String(token)).toBeNull();
      else expect(body.totalCount, String(token)).toBeGreaterThanOrEqual(want.length);
      expect(body.degraded).toBeUndefined();
    }
  });
}
  it("pages are disjoint, newest first, hasNextPage only when more rows exist", async () => {
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
    const FT = titlesWhere(oracleType("full-time")).length;
    expect(FT).toBeGreaterThan(2);
    const get = async (p: number) => {
      const res = await nextRecommended(new Request(`http://localhost/api/jobs/recommended?jobType=full-time&page=${p}&pageSize=1`, auth("tok-pro")));
      expect(res.status).toBe(200);
      return res.json();
    };
    const seen: string[] = [];
    const dates: string[] = [];
    for (let p = 1; p <= FT; p++) {
      const body = await get(p);
      expect(body.jobs).toHaveLength(1);
      expect(body.hasNextPage, `page ${p}`).toBe(p < FT);
      seen.push(body.jobs[0].id);
      dates.push(body.jobs[0].postedAt);
    }
    expect(new Set(seen).size).toBe(FT);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect((await get(FT + 1)).jobs).toHaveLength(0);
  });
  it("cursor paging returns the same rows in the same order as page-number paging", async () => {
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
    const byPage: string[] = [];
    const byCursor: string[] = [];
    let cursor: string | null = null;
    for (let p = 1; p <= 8; p++) {
      const numbered = await nextRecommended(new Request(`http://localhost/api/jobs/recommended?jobType=full-time&page=${p}&pageSize=3`, auth("tok-pro")));
      expect(numbered.status).toBe(200);
      const nb = await numbered.json();
      byPage.push(...nb.jobs.map((j: any) => j.id));

      const qs = cursor
        ? `http://localhost/api/jobs/recommended?jobType=full-time&pageSize=3&cursor=${encodeURIComponent(cursor)}`
        : `http://localhost/api/jobs/recommended?jobType=full-time&page=1&pageSize=3`;
      // Walking continues until the cursor runs out, which includes the null-posted segment at the end of the list.
      const keyed = await nextRecommended(new Request(qs, auth("tok-pro")));
      expect(keyed.status).toBe(200);
      const kb = await keyed.json();
      byCursor.push(...kb.jobs.map((j: any) => j.id));
      cursor = kb.nextCursor ?? null;
      expect(kb.jobs.map((j: any) => j.id), `page ${p}`).toEqual(nb.jobs.map((j: any) => j.id));
      // The walk is over when the cursor is: asking again would re-request page 1 and compare the list's start with
      // the page-number walk's empty tail.
      if (!cursor) break;
    }
    // Same rows, same order, both ways - the cursor is a page-number substitute, not a different list.
    expect(byCursor).toEqual(byPage);
    expect(new Set(byCursor).size).toBe(byCursor.length);
  });
  it("a page with nothing after it hands back no cursor", async () => {
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
    // Every full-time row fits on one page, so the list ends here: a cursor would send the reader into an empty page.
    const res = await nextRecommended(new Request(`http://localhost/api/jobs/recommended?jobType=full-time&page=1&pageSize=50`, auth("tok-pro")));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hasNextPage).toBe(false);
    expect(body.nextCursor).toBeUndefined();
  });

  it("guest and Free rows are formatted exactly as on the ranked path (same lock rules)", async () => {
    const off = [await page(1, 50), await page(1, 50, "tok-free")];
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
    const on = [await page(1, 50), await page(1, 50, "tok-free")];
    for (let i = 0; i < 2; i++) {
      expect(on[i].jobs.map((j: any) => ({ ...j, matchScore: 0, scoreRevision: 0 }))).toEqual(off[i].jobs.map((j: any) => ({ ...j, matchScore: 0, scoreRevision: 0 })));
    }
  });
  it("flag off leaves the ranked-pool answer unchanged", async () => {
    const off = await page(1, 50, "tok-pro");
    expect(titles(off)).toEqual(want);
  });
});

describe("RECOMMENDED_FILTERED_DB_PAGING: unfiltered For You continues past the 1000-row ranked pool", () => {
  afterEach(() => { delete process.env.RECOMMENDED_FILTERED_DB_PAGING; });
  const TOTAL = 1130;
  const seed = () => {
    // The last 5 rows have no posted_at: they sort after every dated row and must still be reachable in the tail.
    const rows = Array.from({ length: TOTAL }, (_, k) => job(100 + k, { title: `Engineer ${k}`, job_type: "full-time", remote: false, location: "Austin, TX", remote_scope: null, ...(k >= TOTAL - 5 ? { posted_at: null, created_at: day(k) } : {}) } as any));
    state.tables.jobs = rows.map((r) => ({ ...r }));
    state.tables.jobs_public = rows.map((r) => ({ ...r }));
  };
  const getPage = async (p: number) => {
    const res = await nextRecommended(new Request(`http://localhost/api/jobs/recommended?page=${p}&pageSize=50`));
    expect(res.status).toBe(200);
    return res.json();
  };
  it("flag off: the list ends at the 1000-row pool (unchanged)", async () => {
    seed();
    expect((await getPage(20)).jobs).toHaveLength(50);
    expect((await getPage(21)).jobs).toHaveLength(0);
  });
  it("flag on: pages continue to the end of inventory with no duplicates", async () => {
    seed();
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
    const ids: string[] = [];
    let last: any = null;
    for (let p = 1; p <= 24; p++) {
      const body = await getPage(p);
      ids.push(...body.jobs.map((j: any) => j.id));
      last = body;
      if (!body.hasNextPage && body.jobs.length < 50) break;
    }
    expect(ids).toHaveLength(TOTAL);
    expect(new Set(ids).size).toBe(TOTAL);
    expect(last.hasNextPage).toBe(false);
  });

  // 12 Dec, owner: "the list must not finish and must not repeat". The tail used to stop after
  // FEED_TAIL_CARD_BUDGET (200) cards past the pool, so a reader whose matched set was larger than the
  // pool hit a wall at 1,200 rows no matter how far they scrolled. This walk is deliberately longer than
  // that budget and includes the null-posted segment at the end, so it fails both ways the list can lie:
  // by stopping early, and by serving a row twice.
  it("a walk longer than the old 200-card tail budget reaches every row exactly once", async () => {
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
    const TOTAL = 1605; // 1,000 pool + 600 dated tail + 5 null-posted rows at the very end
    const rows = Array.from({ length: TOTAL }, (_, k) =>
      job(100 + k, { title: `Engineer ${k}`, job_type: "full-time", remote: false, location: "Austin, TX", remote_scope: null, ...(k >= TOTAL - 5 ? { posted_at: null, created_at: day(k) } : {}) } as any)
    );
    state.tables.jobs = rows.map((r) => ({ ...r }));
    state.tables.jobs_public = rows.map((r) => ({ ...r }));

    const ids: string[] = [];
    let last: any = null;
    for (let p = 1; p <= 40; p++) {
      last = await getPage(p);
      ids.push(...last.jobs.map((j: any) => j.id));
      if (!last.hasNextPage && last.jobs.length < 50) break;
    }
    expect(new Set(ids).size, "no row served twice").toBe(ids.length);
    expect(ids, "every matched row is reachable").toHaveLength(TOTAL);
    expect(last.hasNextPage).toBe(false);
  });

  // 12 Dec: the continuation has two shapes and they must agree. By page number the tail is walked by OFFSET
  // inside itself, which costs more the deeper it goes (40th page 1,274 ms against 24 ms for the first, measured on
  // jobs_public); by cursor it reads after the anchor (45 ms at the same depth). The seed gives the null-posted
  // segment 60 rows, so it needs two pages of 50: that is the only place the two walks can disagree, and the place
  // a pager repeats instead of advancing.
  it("the continuation walks by cursor to the same rows, in the same order, as by page number", async () => {
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
    const N = 1090; // 1,000 pool + 30 dated tail + 60 null-posted
    const rows = Array.from({ length: N }, (_, k) =>
      job(100 + k, { title: `Engineer ${k}`, job_type: "full-time", remote: false, location: "Austin, TX", remote_scope: null, ...(k >= N - 60 ? { posted_at: null, created_at: day(k) } : {}) } as any)
    );
    state.tables.jobs = rows.map((r) => ({ ...r }));
    state.tables.jobs_public = rows.map((r) => ({ ...r }));

    const byPage: string[] = [];
    for (let p = 21; p <= 24; p++) byPage.push(...(await getPage(p)).jobs.map((j: any) => j.id));

    let body: any = await getPage(20);
    let cursor: string | null = body.nextCursor ?? null;
    expect(cursor, "the last pool page hands back a cursor").toBeTruthy();
    const byCursor: string[] = [];
    for (let guard = 0; cursor && guard < 10; guard++) {
      const res = await nextRecommended(new Request(`http://localhost/api/jobs/recommended?pageSize=50&cursor=${encodeURIComponent(cursor)}`));
      expect(res.status).toBe(200);
      body = await res.json();
      byCursor.push(...body.jobs.map((j: any) => j.id));
      cursor = body.nextCursor ?? null;
    }
    expect(new Set(byCursor).size, "no row served twice").toBe(byCursor.length);
    expect(byCursor).toHaveLength(N - 1000); // the 30 dated + 60 null-posted rows
    expect(byCursor).toEqual(byPage);
  });

  // QA, 11 Dec: the probe row is counted BEFORE the id filter. A tail probe that happens to be a row this list
  // already served is still proof that the query had more rows; filtering first and then comparing reported the end of
  // the list one page early - the lying end the owner photographed. This seed makes that probe a duplicate on purpose:
  // 1000 dated rows fill the pool, one more row carries an id the pool already holds (the duplicate a join or an
  // upsert race leaves behind) and is older than the pool's last row, so the tail query returns it, and 50 genuinely
  // older rows follow it. Counted first, the 51 raw rows keep the list open; filtered first, the page sees 50 fresh
  // rows against take=50 and calls that the end.
  it("a tail probe row that duplicates a served row still proves there is more (count before filter)", async () => {
    const rows = Array.from({ length: 1000 }, (_, k) => job(2000 + k, { title: `Engineer ${k}`, job_type: "full-time", remote: false, location: "Austin, TX", remote_scope: null } as any));
    // Same id as the pool's oldest row (2000 + 999), dated older: the tail query returns it, the page already has it.
    rows.push(job(2999, { title: "Engineer 999", job_type: "full-time", remote: false, location: "Austin, TX", remote_scope: null, posted_at: day(1200), created_at: day(1200) } as any));
    for (let k = 0; k < 50; k++) {
      rows.push(job(5000 + k, { title: `Older Engineer ${k}`, job_type: "full-time", remote: false, location: "Austin, TX", remote_scope: null, posted_at: day(1000 + k), created_at: day(1000 + k) } as any));
    }
    state.tables.jobs = rows.map((r) => ({ ...r }));
    state.tables.jobs_public = rows.map((r) => ({ ...r }));
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";

    const served = new Set<string>();
    for (let p = 1; p <= 20; p++) for (const j of (await getPage(p)).jobs) served.add(j.id);
    expect(served.size).toBe(1000); // the pool

    const tail = await getPage(21);
    expect(tail.hasNextPage).toBe(true); // the probe was a row page 20 already served, and there is still one more
    expect(tail.jobs).toHaveLength(50);
    for (const j of tail.jobs) expect(served.has(j.id)).toBe(false); // the page serves fresh rows, never the duplicate
  });
});

// Combination matrix (owner, 8 Dec): every job type value x each other filter, on every server path, for guest/Free/Pro.
describe("the paging fields are always present on /api/jobs/recommended", () => {
  // QA live, 11 Dec: with saved filters the response carried no hasNextPage at all, the feed page read it as
  // Boolean(undefined) and stopped after its first batch of 10 cards while the server had 25 rows and more pages.
  const seed = (n: number) => {
    const rows = Array.from({ length: n }, (_, k) => job(7000 + k, { title: `FT ${k}`, job_type: "full-time", remote: false, location: "Austin, TX", remote_scope: null } as any));
    state.tables.jobs = rows.map((r) => ({ ...r }));
    state.tables.jobs_public = rows.map((r) => ({ ...r }));
  };
  it("a full page says there may be more, a short page says there is not", async () => {
    seed(30);
    const full = await (await nextRecommended(new Request("http://localhost/api/jobs/recommended?jobType=full-time&pageSize=25"))).json();
    expect(full.jobs).toHaveLength(25);
    expect(full.hasNextPage).toBe(true); // a boolean, not an absent field

    seed(2);
    const short = await nextRecommended(new Request("http://localhost/api/jobs/recommended?jobType=full-time&pageSize=25"));
    const sb = await short.json();
    expect(sb.jobs).toHaveLength(2);
    expect(sb.hasNextPage).toBe(false); // present and false, so the client stops on evidence, not on undefined
  });
});

describe("Filter combination matrix: job type x work model / country / category on search, recommended (flag off) and recommended (DB-paging)", () => {
  const TYPES: Array<string | null> = ["full-time", "part-time", "contract", "internship", "other", "job", null];
  const MODELS = [
    { loc: "Austin, TX (Hybrid)", scope: "hybrid", remote: false },
    { loc: "Remote", scope: null, remote: true },
    { loc: "Austin, TX", scope: "onsite", remote: false },
  ];
  const COUNTRIES = ["US", "GB"];
  const CATS = ["engineering", "design"];
  type M = { title: string; type: string | null; model: number; cc: string; cat: string };
  const meta: M[] = [];
  const seed = () => {
    meta.length = 0;
    const rows: any[] = [];
    let i = 0;
    for (const t of TYPES) for (let m = 0; m < MODELS.length; m++) for (const cc of COUNTRIES) for (const cat of CATS) {
      const title = `Role ${i}`;
      meta.push({ title, type: t, model: m, cc, cat });
      rows.push(job(300 + i, { title, job_type: t, remote: MODELS[m].remote, location: MODELS[m].loc, remote_scope: MODELS[m].scope, category: cat, country_code: cc } as any));
      i++;
    }
    state.tables.jobs = rows.map((r) => ({ ...r }));
    state.tables.jobs_public = rows.map((r) => ({ ...r }));
  };
  const typeOk = (m: M, sel: string) => {
    const t = (m.type || "").toLowerCase();
    if (!t) return false;
    const k = sel.toLowerCase();
    const key = k.includes("full") ? "full" : k.includes("contract") ? "contract" : k.includes("part") ? "part" : k.includes("intern") ? "intern" : k;
    return t.includes(key);
  };
  const modelOk = (m: M, sel: string) => (sel === "hybrid" ? m.model === 0 : sel === "remote" ? m.model === 1 : m.model === 2);
  const others: Array<{ name: string; qs: string; ok: (m: M) => boolean }> = [
    { name: "none", qs: "", ok: () => true },
    ...["hybrid", "remote", "onsite"].map((w) => ({ name: `wm:${w}`, qs: `workModel=${w}`, ok: (m: M) => modelOk(m, w) })),
    ...COUNTRIES.map((c) => ({ name: `cty:${c}`, qs: `country_code=${c}`, ok: (m: M) => m.cc === c })),
    ...CATS.map((c) => ({ name: `cat:${c}`, qs: `category=${c}`, ok: (m: M) => m.cat === c })),
    { name: "wm:hybrid+cty:US", qs: "workModel=hybrid&country_code=US", ok: (m: M) => modelOk(m, "hybrid") && m.cc === "US" },
  ];
  const run = async (path: "search" | "rec", qs: string, token?: string) => {
    const route = path === "search" ? nextSearch : nextRecommended;
    const res = await route(new Request(`http://localhost/api/jobs/${path === "search" ? "search" : "recommended"}?${qs}&pageSize=50`, auth(token)));
    expect(res.status, qs).toBe(200);
    return res.json();
  };
  afterEach(() => { delete process.env.RECOMMENDED_FILTERED_DB_PAGING; });
  for (const sel of ["full-time", "part-time", "contract", "internship", "other", "job"]) {
    it(`job type "${sel}" x every other filter matches the oracle everywhere`, async () => {
      seed();
      const failures: string[] = [];
      for (const o of others) {
        const qs = `jobType=${sel}${o.qs ? "&" + o.qs : ""}`;
        const want = meta.filter((m) => typeOk(m, sel) && o.ok(m)).map((m) => m.title).sort();
        for (const token of [undefined, "tok-free", "tok-pro"]) {
          for (const [label, flag, path] of [["search", "", "search"], ["rec-off", "", "rec"], ["rec-dbpaging", "1", "rec"]] as const) {
            if (flag) process.env.RECOMMENDED_FILTERED_DB_PAGING = flag; else delete process.env.RECOMMENDED_FILTERED_DB_PAGING;
            const got = titles(await run(path, qs, token));
            if (JSON.stringify(got) !== JSON.stringify(want)) failures.push(`${label} ${token ?? "guest"} ${qs}: got ${got.length} want ${want.length}`);
          }
        }
      }
      expect(failures).toEqual([]);
    });
  }
});

describe("For You free-text search: Pro matches title+company first, description only to fill a page", () => {
  const get = async (q: string, token?: string) => {
    const res = await nextRecommended(new Request(`http://localhost/api/jobs/recommended?search=${encodeURIComponent(q)}&pageSize=50`, auth(token)));
    expect(res.status).toBe(200);
    return res.json();
  };
  it("a title word matches title rows for guest, Free and Pro", async () => {
    for (const token of [undefined, "tok-free", "tok-pro"]) {
      const body = await get("Intern", token);
      expect(titles(body), String(token)).toEqual(["Engineering Intern"]);
    }
  });
  it("a description-only word: Pro still finds it through the second query, non-Pro does not (unchanged rule)", async () => {
    expect((await get("Listed requirements", "tok-pro")).jobs.length).toBe(JOBS.length);
    expect((await get("Listed requirements")).jobs).toHaveLength(0);
    expect((await get("Listed requirements", "tok-free")).jobs).toHaveLength(0);
  });
  it("a word that matches nothing returns an empty list, not a degraded/retry answer", async () => {
    const res = await nextRecommended(new Request("http://localhost/api/jobs/recommended?search=zzzznomatch&pageSize=20", auth("tok-pro")));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    expect((await res.json()).jobs).toHaveLength(0);
  });
});


// The city filter must not depend on whether the reader picked the suffixed form or typed the bare name. Live bug,
// 13 Dec 2026: "Kolkata, West Bengal" returned zero cards while "Kolkata" returned 25. The route ran the value through
// sanitizeSearchQuery, which strips the comma, and then searched for "kolkata west bengal" as one substring - a string
// that appears in no row. The state name was never dropped; it was glued to the city and never interpreted.
describe("CITY_FILTER_PAIR: the suffixed form and the bare name return the same set", () => {
  const indianRows = [
    "Kolkata, West Bengal, India",
    "Kolkata, India",
    "Mumbai, Maharashtra, India",
    "Bengaluru, Karnataka, India",
    "Bangalore, Karnataka, India",
    "Pune, Maharashtra, India",
    "Hyderabad, Telangana, India",
    "Chennai, Tamil Nadu, India",
  ].map((location, i) => ({ ...job(i + 40, { title: `Engineer ${i}`, job_type: "full-time", remote: false, location, remote_scope: "onsite" }), country_code: "IN", country: "India" }));

  beforeEach(() => {
    // Merge rather than replace: the recommended route needs the harness's subscriptions and preferences to survive.
    state.tables = { ...state.tables, jobs: indianRows.map((j) => ({ ...j })), jobs_public: indianRows.map((j) => ({ ...j })) };
  });

  const idsFor = async (location: string) => {
    const res = await nextSearch(new Request(`http://localhost/api/jobs/search?location=${encodeURIComponent(location)}&pageSize=50`));
    const body: any = await res.json();
    return (body.jobs || []).map((j: any) => j.id).sort();
  };

  const PAIRS: Array<[string, string]> = [
    ["Kolkata, West Bengal", "Kolkata"],
    ["Mumbai, Maharashtra", "Mumbai"],
    ["Bengaluru, Karnataka", "Bengaluru"],
    ["Pune, Maharashtra", "Pune"],
    ["Hyderabad, Telangana", "Hyderabad"],
    ["Chennai, Tamil Nadu", "Chennai"],
  ];

  for (const [suffixed, bare] of PAIRS) {
    it(`${suffixed} === ${bare}`, async () => {
      const fromSuffix = await idsFor(suffixed);
      const fromBare = await idsFor(bare);
      expect(fromSuffix.length, `${suffixed} must not be empty`).toBeGreaterThan(0);
      expect(fromSuffix).toEqual(fromBare);
    });
  }

  it("lands both spellings of a metro on the same rows", async () => {
    expect(await idsFor("Bengaluru, Karnataka")).toEqual(await idsFor("Bangalore"));
  });

  it("does not widen one city's filter to another's", async () => {
    const kolkata = await idsFor("Kolkata, West Bengal");
    const chennai = await idsFor("Chennai, Tamil Nadu");
    expect(kolkata.some((id: string) => chennai.includes(id))).toBe(false);
  });

  // The fourth copy: the Recommended tab had the same comma-stripping block, and it is the tab a Pro reader lands on.
  const recIdsFor = async (location: string) => {
    const res = await nextRecommended(new Request(`http://localhost/api/jobs/recommended?location=${encodeURIComponent(location)}&pageSize=50`, auth("tok-pro")));
    const body: any = await res.json();
    return (body.jobs || []).map((j: any) => j.id).sort();
  };

  for (const [suffixed, bare] of PAIRS) {
    it(`recommended: ${suffixed} === ${bare}`, async () => {
      const fromSuffix = await recIdsFor(suffixed);
      const fromBare = await recIdsFor(bare);
      expect(fromSuffix.length, `recommended ${suffixed} must not be empty`).toBeGreaterThan(0);
      expect(fromSuffix).toEqual(fromBare);
    });
  }
});


// Delhi NCR is the one metro in the registry whose aliases are separate cities, so it carries a subCities table: each
// city answers for its own spellings and only the region name expands to all of it. Selecting "Gurugram" used to
// expand to every alias of the metro and return Noida rows - the chip said one place and the list showed another.
//
// The region itself is the NCR Planning Board's constituent list (ncrpb.nic.in/ncrconstituent.html, as on April 2018),
// because a filter called Delhi NCR that carries part of the region lies by omission in the same way.
describe("METRO_CITY_SCOPE: a city inside Delhi NCR answers for itself, the region answers for all of it", () => {
  const ncr = TRUSTED_CITIES.find((c) => c.id === "delhi-ncr")!;
  const subCities = ncr.subCities || {};
  const titleCase = (s: string) => s.split(" ").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

  // One row per spelling of every city in the region, so a city added to the registry is covered here without anyone
  // remembering to add a case for it.
  const metroRows: Array<{ key: string; row: any }> = [];
  Object.entries(subCities).forEach(([name, spellings], cityIndex) => {
    spellings.forEach((spelling, spellingIndex) => {
      metroRows.push({
        key: name,
        row: {
          ...job(cityIndex * 10 + spellingIndex + 80, {
            title: `${titleCase(name)} Engineer`,
            job_type: "full-time",
            remote: false,
            location: `${titleCase(spelling)}, India`,
            remote_scope: "onsite",
          }),
          country_code: "IN",
          country: "India",
        },
      });
    });
  });

  const keyOf = (id: string) => metroRows.find((r) => r.row.id === id)?.key ?? "";

  beforeEach(() => {
    state.tables = {
      ...state.tables,
      jobs: metroRows.map((r) => ({ ...r.row })),
      jobs_public: metroRows.map((r) => ({ ...r.row })),
    };
  });

  const citiesFor = async (location: string) => {
    const res = await nextSearch(new Request(`http://localhost/api/jobs/search?location=${encodeURIComponent(location)}&pageSize=50`));
    const body: any = await res.json();
    return [...new Set((body.jobs || []).map((j: any) => keyOf(j.id)))].sort();
  };

  it("every city in the region returns its own rows and no neighbour's", async () => {
    const names = Object.keys(subCities);
    expect(names.length, "the registry must carry the region's cities").toBeGreaterThan(20);
    for (const name of names) {
      const returned = await citiesFor(name);
      expect(returned, `${name} must return its own rows`).toContain(name);
      expect(returned.filter((other) => other !== name), `${name} must not return a neighbour's rows`).toEqual([]);
    }
  });

  it("both spellings of a city land on the same rows", async () => {
    for (const [name, spellings] of Object.entries(subCities)) {
      if (spellings.length < 2) continue;
      const first = await citiesFor(spellings[0]);
      for (const spelling of spellings.slice(1)) {
        expect(await citiesFor(spelling), `${name}: ${spelling} must equal ${spellings[0]}`).toEqual(first);
      }
    }
  });

  it("Gurugram returns Gurugram and its old spelling, and no Noida row", async () => {
    const cities = await citiesFor("Gurugram, Haryana");
    expect(cities).toContain("gurugram");
    expect(cities).not.toContain("noida");
  });

  it("the region name still returns the whole region", async () => {
    expect(await citiesFor("Delhi NCR")).toEqual(Object.keys(subCities).sort());
  });
});
