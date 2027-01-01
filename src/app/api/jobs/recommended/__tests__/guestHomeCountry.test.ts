// A signed-out request that names no place was answered with the newest rows of the whole corpus. Read live, 1 Jan 2027,
// build 34cd02c577e9: /api/jobs/recommended?limit=20 answered 200, personalized false, order ranked, and the first eight
// jobs were all in the US. The feed's default country has been India since 19 Dec, and only the page applied it.
// Mocked Supabase only. The fixture is that read: every US row is newer than every other row.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ jobs: [] as any[], poolFails: false }));

vi.mock("@supabase/supabase-js", () => {
  const read = (table: string) => {
    const keep: Array<(r: any) => boolean> = [];
    let window: [number, number] | null = null;
    const answer = () => {
      if (!table.startsWith("jobs")) return { data: [], error: null };
      if (state.poolFails && window && window[1] - window[0] > 100) return { data: null, error: { message: "injected pool failure" } };
      const rows = state.jobs.filter((r) => keep.every((k) => k(r))).sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1));
      return { data: window ? rows.slice(window[0], window[1] + 1) : rows, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (ok: any, no: any) => Promise.resolve(answer()).then(ok, no);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: answer().data?.[0] ?? null, error: null });
        if (p === "eq") return (c: string, v: unknown) => (keep.push((r) => r[c] === v), b);
        if (p === "in") return (c: string, v: unknown[]) => (keep.push((r) => v.includes(r[c])), b);
        if (p === "is") return (c: string, v: unknown) => (keep.push((r) => (r[c] ?? null) === v), b);
        if (p === "or") return (e: string) => (keep.push((r) => matchesPostgrestOr(e, r)), b);
        if (p === "gte") return (c: string, v: any) => (keep.push((r) => r[c] >= v), b);
        if (p === "lt") return (c: string, v: any) => (keep.push((r) => r[c] < v), b);
        if (p === "range") return (f: number, t: number) => ((window = [f, t]), b);
        if (p === "limit") return (n: number) => ((window = [0, n - 1]), b);
        return () => b;
      },
    });
    return b;
  };
  return { createClient: () => ({
    auth: { getUser: async (token: string) => ({ data: { user: token === "t" ? { id: "u1", email: "u1@example.invalid" } : null }, error: null }) },
    from: read,
    rpc: () => read("jobs"),
  }) };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
const FREE = { isPro: false, status: "none", planName: "Free Tier", inGracePeriod: false };
vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: async () => FREE, getServerEntitlementOrNull: async () => FREE }));

const now = Date.now();
const job = (id: string, hoursOld: number, o: Record<string, unknown>) => ({
  id, title: `Role ${id}`, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", job_type: "full-time",
  remote: false, remote_scope: "onsite", remote_eligibility: "unknown", source_type: "ats", source: "ats", status: "active", is_active: true,
  posted_at: new Date(now - hoursOld * 3600e3).toISOString(), created_at: new Date(now - hoursOld * 3600e3).toISOString(), ...o,
});
const many = (n: number, make: (i: number) => any) => Array.from({ length: n }, (_, i) => make(i));
const US = many(30, (i) => job(`us-${i}`, 1 + i / 100, { location: "Pleasanton, CA", country_code: "US", country: "US" }));
const INDIA = many(30, (i) => job(`in-${i}`, 50 + i, { location: "Bengaluru, India", country_code: "IN", country: "IN" }));
const REMOTE_US = job("remote-us", 2, { location: "Remote - US", country_code: "US", country: "US", remote: true, remote_scope: "remote", remote_eligibility: "country_restricted" });
// Stored under the remote-anywhere sentinel, but restricted to one country.
const REMOTE_LOCKED = job("remote-locked", 2, { location: "Remote", country_code: "XX", country: null, remote: true, remote_scope: "remote", remote_eligibility: "country_restricted" });
// Passes the query, because no country is stored, and is dropped by the eligibility rule, because its text names one.
const textNamesGermany = (n: number) => many(n, (i) => job(`de-${i}`, 1 + i / 100, { location: "Remote - Germany", country_code: "XX", country: null, remote: true, remote_scope: "remote" }));
const REMOTE_OPEN = job("remote-open", 2, { location: "Remote", country_code: "XX", country: null, remote: true, remote_scope: "remote" });

let GET: (r: Request) => Promise<Response>;
let cheapDegradedResponse: any;
const ask = async (qs = "", headers: Record<string, string> = {}) => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?limit=20${qs}`, { headers }));
  const body = await res.json();
  return { res, body, ids: (body.jobs ?? []).map((j: any) => String(j.id)) as string[] };
};
const fromUS = (ids: string[]) => ids.filter((id) => id.startsWith("us-") || id === "remote-us" || id === "remote-locked");

beforeAll(async () => {
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
  cheapDegradedResponse = (await import("@/lib/jobs/deadlineFallback")).cheapDegradedResponse;
}, 30000);
beforeEach(() => {
  for (const [k, v] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  })) vi.stubEnv(k, v);
  Object.assign(state, { jobs: [...US, REMOTE_US, REMOTE_LOCKED, REMOTE_OPEN, ...INDIA], poolFails: false });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe.each([["with the country rule on", "true"], ["with the country rule off", ""]])("a signed-out request that names no place, %s", (_name, equality) => {
  beforeEach(() => { vi.stubEnv("CM_COUNTRY_EQUALITY_ONLY", equality); });

  it("gets India and work open to anyone, never the newest US rows", async () => {
    const { res, body, ids } = await ask();
    expect(res.status).toBe(200);
    expect(ids).toHaveLength(20);
    expect(fromUS(ids)).toEqual([]);
    expect(ids).toContain("remote-open");
    expect(body.personalized).toBe(false);
    expect(res.headers.get("x-cm-order")).toBe("ranked");
    expect(res.headers.get("x-cm-degraded")).toBeNull();
  });

  it("never reaches a US row on a later page, and repeats nothing", async () => {
    const seen: string[] = [];
    let cursor = "";
    for (let page = 1; page <= 6; page++) {
      const { body, ids } = await ask(`&page=${page}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      seen.push(...ids);
      if (!body.nextCursor) break;
      cursor = body.nextCursor;
    }
    expect(fromUS(seen)).toEqual([]);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.filter((id) => id.startsWith("in-"))).toHaveLength(INDIA.length);
  });

  it("keeps the country when the pool read fails and a cheaper read answers", async () => {
    state.poolFails = true;
    const { res, ids } = await ask();
    expect(res.status).toBe(200);
    expect(ids.length).toBeGreaterThan(0);
    expect(fromUS(ids)).toEqual([]);
  });
});

describe("what the default does not do", () => {
  it("adds one field to the answer, the eligibility report, and none when the guest asks for every country", async () => {
    const { appliedEligibility, ...plain } = (await ask()).body;
    const everywhere = (await ask("&country_code=all")).body;
    expect(appliedEligibility.countries).toEqual(["India"]);
    expect(everywhere).not.toHaveProperty("appliedEligibility");
    expect(Object.keys(plain).sort()).toEqual(Object.keys(everywhere).sort());
    expect(Object.keys(plain.jobs[0]).sort()).toEqual(Object.keys(everywhere.jobs[0]).sort());
  });

  it.each([
    ["every country, spelled country_code", "&country_code=all"],
    ["every country, spelled countryCode", "&countryCode=any"],
    ["the US by code", "&country_code=US"],
    ["a US city", "&location=Pleasanton"],
  ])("stands aside when the request names %s", async (_what, qs) => {
    const { ids } = await ask(qs);
    expect(ids.length).toBeGreaterThan(0);
    expect(fromUS(ids).length).toBeGreaterThan(0);
  });

  it("does not touch a signed-in reader who saved no country", async () => {
    const { ids } = await ask("", { Authorization: "Bearer t" });
    expect(ids).toHaveLength(20);
    expect(ids.filter((id) => id.startsWith("us-")).length).toBeGreaterThan(15);
  });
});

describe("a signed-out request on the default says what the eligibility rule cost it", () => {
  // No request here carries a token. The pool is 25 rows and a request with no place reads no spare ones.
  beforeEach(() => {
    vi.stubEnv("CM_COUNTRY_EQUALITY_ONLY", "true");
    vi.stubEnv("RECOMMENDED_POOL_ROWS", "25");
  });

  it("declares the places lost beside filteredOut", async () => {
    // 20 dropped rows are the newest, so the 25 rows read hold 5 India ones while 25 more India rows wait below.
    state.jobs = [...textNamesGermany(20), ...INDIA];
    const { res, body, ids } = await ask();
    expect(res.status).toBe(200);
    expect(body.personalized).toBe(false);
    expect(body.degraded).toBeUndefined();
    expect(body.appliedEligibility).toEqual({ countries: ["India"], filteredOut: 20, poolShortBy: 20 });
    expect(ids.filter((id) => id.startsWith("de-"))).toEqual([]);
  });

  it("leaves poolShortBy out when the read saw every match", async () => {
    // 20 dropped and 4 kept: 24 rows, under the limit of 25, so nothing is left below the window.
    state.jobs = [...textNamesGermany(20), ...INDIA.slice(0, 4)];
    expect((await ask()).body.appliedEligibility).toEqual({ countries: ["India"], filteredOut: 20 });
  });

  it("leaves poolShortBy out when the rule dropped nothing", async () => {
    state.jobs = [...INDIA];
    expect((await ask()).body.appliedEligibility).toEqual({ countries: ["India"], filteredOut: 0 });
  });

  it("gives the same report and the same jobs as a signed-out request that names India", async () => {
    state.jobs = [...textNamesGermany(20), ...INDIA];
    const plain = await ask();
    const named = await ask("&country_code=IN");
    expect(named.body.appliedEligibility.poolShortBy).toBe(20);
    expect(plain.body.appliedEligibility).toEqual(named.body.appliedEligibility);
    expect(plain.ids).toEqual(named.ids);
  });
});

describe("the answer a request gets when it ran out of time", () => {
  const late = async (headers: Record<string, string> = {}, resolved: any = { isPro: null }) => {
    const res: Response = await cheapDegradedResponse(
      new Request("http://localhost/api/jobs/recommended?pageSize=20", { headers }),
      { requestId: "r", finish: () => {} }, 6500, 6500, undefined, resolved,
    );
    return { res, ids: ((await res.json()).jobs ?? []).map((j: any) => String(j.id)) as string[] };
  };

  it("is India's newest for a signed-out request", async () => {
    const { res, ids } = await late();
    expect(res.status).toBe(200);
    expect(ids).toHaveLength(20);
    expect(fromUS(ids)).toEqual([]);
  });

  it("is unchanged for a signed-in reader", async () => {
    const { ids } = await late({ Authorization: "Bearer t" }, { isPro: false, userId: "u1", answers: null });
    expect(ids.filter((id) => id.startsWith("us-")).length).toBeGreaterThan(15);
  });
});
