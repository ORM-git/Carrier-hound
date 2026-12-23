import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { PAGE_ONE_BACKFILL_ROWS } from "@/lib/jobs/pageComposition";

// ?pageSize is capped at 50 server-side: the page query never asks for more than 50 rows (+1 for hasNextPage).
//
// Page 1 also fetches a bounded backfill for the composition cap (PAGE_ONE_BACKFILL_ROWS, 25): the cap holds an
// employer to four rows and must still fill the page, so the first page reads pageSize + 1 + 25 and nothing wider.
// The ceiling below is that sum, taken from the same constant the route uses, so the number cannot drift between the
// test and the code it guards.

const seen = vi.hoisted(() => ({ ranges: [] as Array<[number, number]>, limits: [] as number[] }));

const AUTH = { Authorization: "Bearer tok-in" };

const PAGE_ONE_CEILING = (pageSize: number) => pageSize + 1 + PAGE_ONE_BACKFILL_ROWS;

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: [], count: 0, error: null }).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        if (prop === "range") return (a: number, z: number) => (seen.ranges.push([a, z]), b);
        if (prop === "limit") return (n: number) => (seen.limits.push(n), b);
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (token: string) => (token ? { data: { user: { id: "u-in" } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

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
beforeEach(() => { seen.ranges = []; seen.limits = []; });

const widest = () => Math.max(0, ...seen.ranges.map(([a, z]) => z - a + 1), ...seen.limits);

describe("search pageSize cap", () => {
  it("pageSize=100 is served as at most 50 rows (+1 lookahead)", async () => {
    await search(new Request("https://x.test/api/jobs/search?category=engineering&pageSize=100", { headers: AUTH }));
    expect(widest()).toBeGreaterThan(0);
    expect(widest()).toBeLessThanOrEqual(PAGE_ONE_CEILING(50));
  });
  it("a non-numeric pageSize falls back to the default instead of NaN", async () => {
    const res = await search(new Request("https://x.test/api/jobs/search?category=engineering&pageSize=abc", { headers: AUTH }));
    expect(res.status).toBe(200);
    expect(widest()).toBeLessThanOrEqual(PAGE_ONE_CEILING(25));
  });
});

describe("a page number the offset cannot carry", () => {
  // Contract change (22 Dec): a bare page number past MAX_OFFSET_PAGE is refused before any read, so the clamp this cell
  // used to pin is now unreachable from the request path - page=999999999999999999999 never reaches an offset at all.
  // The clamp stays as internal defence for the pages that are still served; what a caller sees is a 400 that names the
  // bound. The original defect it guarded is preserved below on a page the bound still allows.
  it("is refused with the bound and the way forward, and never reaches a read", async () => {
    seen.ranges.length = 0;
    const res = await search(new Request("https://x.test/api/jobs/search?page=999999999999999999999&pageSize=25", { headers: AUTH }));
    expect(res.status).toBe(400);
    const body: any = await res.json();
    expect(body.reason).toBe("offset-page-out-of-range");
    expect(seen.ranges).toEqual([]);
  });

  it("and a page the bound still allows is a whole number of rows", async () => {
    seen.ranges.length = 0;
    const res = await search(new Request("https://x.test/api/jobs/search?page=100&pageSize=25", { headers: AUTH }));
    expect(res.status).toBe(200);
    // The defect this pins (21 Dec, live): the offset was 2.5e22, a float, and the answer was one row with
    // hasNextPage false. An offset has to be a whole number of rows to mean anything.
    for (const [a, z] of seen.ranges) {
      expect(Number.isSafeInteger(a)).toBe(true);
      expect(Number.isSafeInteger(z)).toBe(true);
    }
  });
});
