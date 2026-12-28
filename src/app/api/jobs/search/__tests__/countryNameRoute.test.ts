// Measured live on production, 19 Dec 2026 (executor): `/api/jobs/search?country=India` returned 0 rows and
// hasMore false, while the same call with `country=IN` returned 25 - and `/api/jobs/recommended?countryCode=India`
// returned 25, because that route has normalised names since 6 Dec. The search route uppercased the raw value and
// matched `country_code`, so a country NAME matched nothing and the reader got an empty feed.
//
// These pin the two spellings to the same clause, which is the only shape that cannot drift back.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const seen = vi.hoisted(() => ({ eqs: [] as Array<[string, string]>, ors: [] as string[] }));

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: [], count: 0, error: null }).then(res, rej);
        if (prop === "select") return () => b;
        if (prop === "eq") return (col: string, val: string) => (seen.eqs.push([col, String(val)]), b);
        if (prop === "or") return (expr: string) => (seen.ors.push(expr), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: async () => ({ isPro: false }), getServerEntitlementOrNull: async () => ({ isPro: false }) }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => { seen.eqs = []; seen.ors = []; });

/** Every country predicate this request emitted, in one comparable string. */
function countryPredicate(): string {
  const eqs = seen.eqs.filter(([col]) => col === "country_code").map(([, val]) => `eq:${val}`);
  const ors = seen.ors.filter((expr) => expr.includes("country_code"));
  return [...eqs, ...ors].join(" | ");
}

describe("a country name and a country code build the same predicate", () => {
  it("normalises India to IN", async () => {
    await search(new Request("https://x.test/api/jobs/search?country=India&pageSize=5"));
    const named = countryPredicate();

    expect(named).not.toBe("");
    // The code is what the predicate matches on. The location-text arm may legitimately spell the name out
    // ("India" must not mean Indiana), so the assertion is on the country_code token, not on the whole expression.
    expect(named.toUpperCase()).toMatch(/COUNTRY_CODE\.(EQ|IN)\.IN\b/);
  });

  it("emits the identical clause for country=India and country=IN", async () => {
    await search(new Request("https://x.test/api/jobs/search?country=India&pageSize=5"));
    const named = countryPredicate();
    seen.eqs = []; seen.ors = [];

    await search(new Request("https://x.test/api/jobs/search?country=IN&pageSize=5"));
    const coded = countryPredicate();

    expect(coded).not.toBe("");
    expect(named).toBe(coded);
  });

  it("still answers the request rather than failing on an unknown name", async () => {
    const res = await search(new Request("https://x.test/api/jobs/search?country=zzqxnowhere&pageSize=5"));
    expect(res.status).toBe(200);
  });
});

// Measured live on build d382e31b, 20 Dec 2026: `/api/jobs/search?countryCode=US` returned rows from EG, IL, IN and
// US - the same page the request with no country at all returns - while `?country_code=US` returned US only, and
// `/api/jobs/recommended` answered US-only for either spelling. One name meant a country filter, the other meant
// none, and nothing said so. The sibling parameters on that line already take both spellings; country did not.
//
// The assertion is on the predicate the route emits, not on a row: an empty predicate is the defect itself, so a
// cell that only counted rows would pass on a fixture that happens to contain US jobs.
describe("countryCode is a name this route answers, not one it ignores", () => {
  it("builds the same country predicate for countryCode=US as for country_code=US", async () => {
    await search(new Request("https://x.test/api/jobs/search?country_code=US&pageSize=5"));
    const snake = countryPredicate();
    expect(snake).not.toBe("");

    seen.eqs = []; seen.ors = [];

    await search(new Request("https://x.test/api/jobs/search?countryCode=US&pageSize=5"));
    const camel = countryPredicate();

    expect(camel).not.toBe("");
    expect(camel).toBe(snake);
  });
});
