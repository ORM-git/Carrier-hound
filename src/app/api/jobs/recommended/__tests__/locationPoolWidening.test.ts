/**
 * The two properties that make dropping the eligibility prefilter safe, pinned at the ROUTE rather than at the
 * predicate. The keeper gated #2863 and mutated the composed tree twice without the suite noticing: setting the
 * overfetch to zero, and replacing the pool's applyEligibilityFilter with a pass-through, both stayed green. Those are
 * exactly the two things that turn the omission from a faster read into a different answer, so they are pinned here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
// The entitlement read builds its own client and goes to the network; a Free verdict is all these cells need, and a
// failed read would answer "entitlement-unknown" before the pool is ever built.
vi.mock("@/lib/billing/serverEntitlement", () => {
  const free = { isPro: false, status: "none", planName: "Free Tier", inGracePeriod: false };
  return { getServerEntitlementOrNull: async () => free, getServerEntitlement: async () => free };
});

const PAGE_SIZE = 25;
const ELIGIBILITY_OVERFETCH = PAGE_SIZE * 4;

let ranges: Array<[number, number]> = [];
// Every read the route builds, with the predicates it carried, so a cell can say what a read ASKED FOR rather than
// only how many rows came back (row 656: the point is the shape of the query, not its answer).
let reads: Array<{ ins: Array<[string, unknown[]]>; ors: string[]; eqs: Array<[string, unknown]> }> = [];

function jobRow(i: number, over: Record<string, unknown> = {}) {
  return {
    id: `job-${i}`, title: `Software Engineer ${i}`, company: `Company ${i}`, company_id: `co_${i}`,
    category: "engineering", remote: false, remote_scope: "onsite", remote_eligibility: null,
    job_type: "full-time", location: `Austin, United States`, country_code: "US", country: "United States",
    salary_min: 100000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "100k - 120k",
    source_type: "direct", source: "direct", status: "active", is_active: true,
    posted_at: new Date().toISOString(), created_at: new Date().toISOString(),
    skills: [], description: "", experience: "0+ years", is_remote: false,
    ...over,
  };
}

/**
 * A PostgREST-shaped client, the same idea route.test.ts uses: rows are seeded per table and the predicates the route
 * builds are EVALUATED against them, so the payload the route serves is the rows that pass its own query. A fake that
 * answered every row would let a broken filter look correct.
 */
function splitTop(clause: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of clause) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function matchTerm(row: any, term: string): boolean {
  const t = term.trim();
  if (t.startsWith("and(")) return splitTop(t.slice(4, -1)).every((x) => matchTerm(row, x));
  if (t.startsWith("or(")) return splitTop(t.slice(3, -1)).some((x) => matchTerm(row, x));
  const [col, op, ...rest] = t.split(".");
  const value = rest.join(".");
  const cell = row[col];
  if (op === "eq") return String(cell) === value;
  if (op === "neq") return cell != null && String(cell) !== value;
  if (op === "is") return value === "null" ? cell == null : String(cell) === value;
  if (op === "ilike") return String(cell ?? "").toLowerCase().includes(value.replace(/^%|%$/g, "").toLowerCase());
  if (op === "gte") return String(cell ?? "") >= value;
  if (op === "lte") return String(cell ?? "") <= value;
  if (op === "in") return value.replace(/^\(|\)$/g, "").split(",").some((v) => String(cell) === v);
  return true;
}

function makeClient(tables: Record<string, any[]>) {
  const builderFor = (table: string) => {
    const preds: Array<(r: any) => boolean> = [];
    const rec = { ins: [] as Array<[string, unknown[]]>, ors: [] as string[], eqs: [] as Array<[string, unknown]> };
    reads.push(rec);
    let range: [number, number] | null = null;
    let limit: number | null = null;
    const rows = () => {
      let data = [...(tables[table] ?? [])].filter((r) => preds.every((p) => p(r)));
      const count = data.length;
      if (range) data = data.slice(range[0], range[1] + 1);
      else if (limit !== null) data = data.slice(0, limit);
      return { data, count, error: null };
    };
    const methods: Record<string, (...args: any[]) => any> = {
      eq: (c: string, v: unknown) => { rec.eqs.push([c, v]); preds.push((r) => r[c] === v); return b; },
      neq: (c: string, v: unknown) => { preds.push((r) => r[c] !== v); return b; },
      in: (c: string, vs: unknown[]) => { rec.ins.push([c, vs]); const set = new Set(vs); preds.push((r) => set.has(r[c])); return b; },
      ilike: (c: string, pattern: string) => { const term = pattern.replace(/^%|%$/g, "").toLowerCase(); preds.push((r) => String(r[c] ?? "").toLowerCase().includes(term)); return b; },
      gte: (c: string, v: any) => { preds.push((r) => String(r[c] ?? "") >= String(v)); return b; },
      lte: (c: string, v: any) => { preds.push((r) => String(r[c] ?? "") <= String(v)); return b; },
      or: (clause: string) => { rec.ors.push(clause); const terms = splitTop(clause); preds.push((r) => terms.some((t) => matchTerm(r, t))); return b; },
      range: (from: number, to: number) => { ranges.push([from, to]); range = [from, to]; return b; },
      limit: (n: number) => { limit = n; return b; },
      maybeSingle: () => Promise.resolve(rows()),
      single: () => Promise.resolve(rows()),
    };
    const b: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "then") return (ok: any, bad: any) => Promise.resolve(rows()).then(ok, bad);
        if (methods[prop]) return methods[prop];
        return () => b;
      },
    });
    return b;
  };

  return {
    from: (table: string) => builderFor(table),
    rpc: () => builderFor("jobs"),
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1", email: "reader@example.com" } }, error: null }) },
  };
}

async function run(query: string, jobs = Array.from({ length: 30 }, (_, i) => jobRow(i + 1)), opts: { fullTiming?: boolean; pageSize?: number; savedCountry?: string } = {}) {
  ranges = [];
  reads = [];
  (globalThis as any).__mockSupabaseClient = makeClient({
    jobs,
    user_preferences: [{
      // The row is only read when it names the reader: the mock evaluates `eq("user_id", ...)`, so a row without one is
      // filtered out and the request carries no saved countries. `savedCountry` seeds that, which is what a two-arm
      // request needs (row 490's other half).
      ...(opts.savedCountry ? { user_id: "u-1" } : {}),
      roles: ["Software Engineer"], experience_level: "mid", remote_preference: "any",
      locations: [opts.savedCountry ?? "United States"], employment_types: ["full-time"], categories: ["engineering"],
      min_salary: null, salary_currency: "USD", preferred_skills: null, eligibility_filter: true,
    }],
    subscriptions: [],
  });
  const { GET } = await import("@/app/api/jobs/recommended/route");
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?page=1&pageSize=${opts.pageSize ?? PAGE_SIZE}&${query}`, {
    headers: {
      Authorization: "Bearer test-token",
      // The per-phase marks are opt-in behind this header AND a confirmed identity (route.ts: `marks.requested`,
      // then `marks.on` only once the bearer resolved). Both are what a live request that reports them sends.
      ...(opts.fullTiming ? { "x-cm-timing": "full" } : {}),
    },
  }));
  const body = await res.json();
  return { body, ranges: [...ranges], timing: res.headers.get("server-timing") || "" };
}

const widest = (rs: Array<[number, number]>) => (rs.length ? Math.max(...rs.map(([, to]) => to)) : -1);

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  // Without this the route refuses a Free reader with a 503 before the pool answer is served, and a 503 carries no
  // phase marks - the cells below would be reading the refusal instead of the read they mean to measure.
  process.env.COMPANY_GROUP_ID_SECRET = "test-hmac-secret-012345678901234567890";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_URL = "https://test.supabase.co";
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.COMPANY_GROUP_ID_SECRET;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_URL;
});

describe("the omission mark is produced on the path production takes", () => {
  // Main, 27 Dec, from a live header rather than from the code: the mark was pushed at exactly one site, inside the
  // `!strictPoolArms` branch, so the solo read - which production does not take - was the only shape that could ever
  // show it. The live header carried countryArmStart, remoteArmStart and countryArm;dur=1825 with no eligOmitted on it.
  // These cells therefore pin the TWO-ARM shape (both arm starts present, so a solo read fails the first assertion
  // rather than passing on the branch that already worked) and the mark on it.
  // The two-arm shape this file used to pin for an explicit country is pinned for a saved country in route.test.ts
  // ("the saved-country pool is read as two ordered arms"), which is the shape row 490 leaves standing. This harness
  // cannot produce it: its prefs row carries no user id, so no request here has a saved country.
  // Row 490 (2 Jan 2027) changed the SHAPE of an explicit-country read, not the mark: the picked-country branch of
  // buildPoolQuery never looks at the arm it is handed, so the two arms asked the same query twice. An explicit country
  // is one solo read now, and the mark is still produced on it. The two-arm shape is pinned by the saved-country case
  // below, which is the shape it was written for.
  it("a location filter carries eligOmitted;overfetch on the read an explicit country takes", { timeout: 20000 }, async () => {
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    try {
      const { timing } = await run("country_code=US&location=Austin", undefined, { fullTiming: true });
      expect(timing, "an explicit country is one read").toContain("soloArm");
      expect(timing, "and it is not the arm shape").not.toContain("countryArmStart");
      expect(timing).toMatch(/eligOmitted;overfetch=\d+/);
    } finally {
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
    }
  });

  it("and does not claim an omission when no location filter is on", { timeout: 20000 }, async () => {
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    try {
      const { timing } = await run("country_code=US", undefined, { fullTiming: true });
      expect(timing).not.toContain("eligOmitted");
      // Row 656: with no location filter there is no omission, and the pick is read as two halves rather than solo.
      expect(timing).toContain("explicitSplit");
    } finally {
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
    }
  });

  // Row 656 (2 Jan 2027). The picked country is a disjunction, so the eligibility prefilter ANDed onto it cannot be
  // served by the country index. On the picked code the prefilter is a tautology, so that half is read as the code
  // alone; the XX and remote half keeps it, because there it decides which rows are eligible.
  it("reads an eligible explicit country as the code alone, with no location pattern", { timeout: 20000 }, async () => {
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    try {
      const { timing } = await run("country_code=IN", undefined, { fullTiming: true, savedCountry: "India" });
      const own = reads.find((r) => r.ins.some(([c, v]) => c === "country_code" && v.length === 1 && v[0] === "IN"));
      expect(own, "one read asks for code IN alone").toBeTruthy();
      expect(own!.ors.join(" | "), "and carries no location pattern").not.toContain("location.ilike");
      const sentinel = reads.find((r) => r.ors.some((o) => o.includes("country_code.eq.XX")));
      expect(sentinel, "the XX and remote part keeps its OR").toBeTruthy();
      expect(sentinel!.ors.join(" | "), "and keeps the prefilter that decides those rows").toContain("location.ilike");
      expect(timing).toContain("explicitSplit");
    } finally {
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
    }
  });

});

describe("the widened window under a location filter", () => {
  it("asks for pageSize x 4 more rows when a location filter is on", { timeout: 20000 }, async () => {
    const withLocation = await run("country_code=US&location=Austin");
    const withoutLocation = await run("country_code=US");
    // eslint-disable-next-line no-console
    console.log("DEBUG ranges without:", JSON.stringify(withoutLocation.ranges), "rows:", withoutLocation.body.jobs?.length, "degraded:", withoutLocation.body.degraded);
    expect(widest(withLocation.ranges) - widest(withoutLocation.ranges)).toBeGreaterThanOrEqual(ELIGIBILITY_OVERFETCH);
  });

  it("does not widen when there is no location filter", { timeout: 20000 }, async () => {
    const a = await run("country_code=US");
    const b = await run("country_code=US&jobType=full-time");
    expect(widest(a.ranges)).toBe(widest(b.ranges));
  });

  // The second cell the keeper asked for - an ineligible row in the widened window never reaching the payload - cannot
  // be written as a failing cell on this query shape, and that is a finding rather than a gap in the harness.
  //
  // I built it in route.test.ts's own harness (state.tables seeding, the route dispatched directly) with a row only the
  // JS authority rejects: country_code null, not remote. Measured with isJobEligible directly: that row is ADMITTED for
  // a US reader (the authority judges a no-country row by its location text), while the only row it rejects - a foreign
  // country, on-site - is already excluded by the saved-countries clause in the query. So with the prefilter removed
  // there is no row the query returns that the authority then drops, and bypassing the authority changes nothing the
  // reader is served on this shape. A cell asserting absence therefore passes with the mutation applied, which is the
  // vacuous coverage the keeper is warning about.
  //
  // What that means for the patch, said plainly: the prefilter removal is safer than feared - the authority and the
  // query agree row for row here - but "the authority still decides" is not demonstrable at the route with a row this
  // shape can produce. Pinning it needs a shape where the two genuinely disagree (a reader whose saved set is wider
  // than their eligibility, or a worldwide row the country clause excludes).
});

describe("eligible rows that ineligible rows pushed out of the pool (1 Jan 2027)", () => {
  // Two arms, a pool of 25 and the location overfetch of 100: the read asks for 125 raw rows. The ineligible rows are the
  // shape the live read returns: remote, no country of their own, restricted to one. They are the newest, so they fill
  // the window first.
  const at = (i: number) => new Date(Date.UTC(2026, 11, 31) - i * 60_000).toISOString();
  const remoteRow = (i: number, restricted: boolean) => jobRow(i, {
    location: "Remote", remote: true, is_remote: true, remote_scope: "remote", country_code: "XX", country: null,
    remote_eligibility: restricted ? "country_restricted" : "unknown", posted_at: at(i), created_at: at(i),
  });
  const corpus = (ineligible: number, eligible: number) =>
    Array.from({ length: ineligible + eligible }, (_, i) => remoteRow(i + 1, i < ineligible));
  const read = async (jobs: any[], pageSize = PAGE_SIZE) => {
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    process.env.RECOMMENDED_POOL_ROWS = "25";
    try {
      const { body, timing } = await run("country_code=US&location=Remote", jobs, { fullTiming: true, pageSize });
      // An explicit country is one read (row 490); the overfetch this describe pins is unchanged by that.
      expect(timing).toContain("soloArm");
      expect(body.degraded).toBeUndefined();
      return body;
    } finally {
      delete process.env.CM_COUNTRY_EQUALITY_ONLY;
      delete process.env.RECOMMENDED_POOL_ROWS;
    }
  };

  it("the overfetched rows reach the eligibility rule instead of being cut before it", { timeout: 20000 }, async () => {
    // 80 ineligible, then 60 eligible. The 125 rows read hold 45 eligible ones, more than the pool of 25 needs.
    const body = await read(corpus(80, 60));
    expect(body.appliedEligibility.filteredOut).toBe(80);
    expect(body.appliedEligibility).not.toHaveProperty("poolShortBy");
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.jobs.every((j: any) => Number(String(j.id).replace("job-", "")) > 80)).toBe(true);
  });

  it("a loss the overfetch cannot cover is declared in the answer", { timeout: 20000 }, async () => {
    // 120 ineligible, then 60 eligible: the 125 rows read hold 5 eligible ones, so the pool of 25 is 20 short.
    const body = await read(corpus(120, 60));
    expect(body.appliedEligibility).toMatchObject({ filteredOut: 120, poolShortBy: 20 });
  });

  it("a read that saw every match declares nothing, however many rows were ineligible", { timeout: 20000 }, async () => {
    const body = await read(corpus(100, 10));
    expect(body.appliedEligibility.filteredOut).toBe(100);
    expect(body.appliedEligibility).not.toHaveProperty("poolShortBy");
  });

  it("a one-card request does not leave its smaller pool for a 25-card reader", { timeout: 20000 }, async () => {
    // The overfetch is four pages, so a one-card request reads 29 rows here and a 25-card request reads 125.
    const store = new Map<string, string>();
    const before = (globalThis as any).caches;
    (globalThis as any).caches = {
      default: {
        match: async (req: Request) => (store.has(req.url) ? new Response(store.get(req.url)) : undefined),
        put: async (req: Request, res: Response) => { store.set(req.url, await res.text()); },
      },
    };
    try {
      await read(corpus(120, 60), 1);
      expect([...store.keys()].some((url) => decodeURIComponent(url).includes("feedpool"))).toBe(true);
      const body = await read(corpus(120, 60));
      expect(body.appliedEligibility).toMatchObject({ filteredOut: 120, poolShortBy: 20 });
    } finally {
      (globalThis as any).caches = before;
    }
  });
});
