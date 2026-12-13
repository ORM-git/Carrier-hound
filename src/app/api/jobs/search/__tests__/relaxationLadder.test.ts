/**
 * Owner, twice in his own words: "list rukna nhi chyiye". A filtered search that runs out of strict matches must
 * continue with rows that relaxed ONE filter, in the shared ladder order (src/lib/jobs/relaxationLadder.ts), instead
 * of ending.
 *
 * These tests assert on the queries the route actually issues, not on mocked rows: a fake client will happily return
 * whatever it is told, so the only honest unit-level question is "did the route stop filtering by location after the
 * strict pass came back empty".
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

type Q = { ilikes: Array<[string, string]>; ors: string[]; gtes: Array<[string, unknown]>; eqs: Array<[string, unknown]>; ins: Array<[string, unknown[]]> };
const seen = vi.hoisted(() => ({ queries: [] as Q[], rows: [] as any[], current: null as Q | null }));

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const q: Q = { ilikes: [], ors: [], gtes: [], eqs: [], ins: [] };
    seen.queries.push(q);
    seen.current = q;
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) =>
          Promise.resolve({ data: seen.rows, count: seen.rows.length, error: null }).then(res, rej);
        if (prop === "select") return () => b;
        if (prop === "or") return (expr: string) => (q.ors.push(expr), b);
        if (prop === "ilike") return (col: string, val: string) => (q.ilikes.push([col, val]), b);
        if (prop === "gte") return (col: string, val: unknown) => (q.gtes.push([col, val]), b);
        if (prop === "eq") return (col: string, val: unknown) => (q.eqs.push([col, val]), b);
        if (prop === "in") return (col: string, vals: unknown[]) => (q.ins.push([col, vals]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
  });
  const mod = await import("../route");
  search = mod.GET as any;
});

const hasLocationIlike = (q: Q) => q.ilikes.some(([c]) => c === "location");

describe("a filtered search relaxes instead of ending", () => {
  it("after an empty strict pass, a later query drops the location filter and keeps the category", async () => {
    seen.queries.length = 0;
    seen.rows = []; // the strict pass finds nothing, which is the state the owner photographs
    const res = await search(new Request("https://x/api/jobs/search?category=engineering&location=Bengaluru&pageSize=5"));
    expect(res.status).toBe(200);

    const first = seen.queries[0];
    expect(hasLocationIlike(first)).toBe(true); // the strict pass filters by the city

    const relaxed = seen.queries.slice(1).filter((q) => !hasLocationIlike(q));
    expect(relaxed.length).toBeGreaterThan(0); // a rung fired: same search, one filter lighter

    // The category is the reader's own statement and relaxes second to last, so it is still applied in the rung
    // that drops location.
    const placeRung = relaxed[0];
    const stillFiltersCategory =
      placeRung.ors.some((e) => /category/i.test(e)) ||
      placeRung.eqs.some(([c]) => c === "category") ||
      placeRung.ins.some(([c]) => c === "category");
    expect(stillFiltersCategory).toBe(true);
  });

  it("with no filters set there is no ladder to climb: exactly one query", async () => {
    seen.queries.length = 0;
    seen.rows = [];
    const res = await search(new Request("https://x/api/jobs/search?pageSize=5"));
    expect(res.status).toBe(200);
    expect(seen.queries.length).toBe(1);
  });

  it("a full strict page never triggers a rung", async () => {
    seen.queries.length = 0;
    seen.rows = Array.from({ length: 10 }, (_, i) => ({
      id: `j${i}`, title: "Engineer", category: "engineering", location: "Bengaluru, India",
      remote: false, country_code: "IN", posted_at: new Date().toISOString(), verified: true,
      is_active: true, status: "active", source_type: "direct",
    }));
    const res = await search(new Request("https://x/api/jobs/search?category=engineering&location=Bengaluru&pageSize=5"));
    expect(res.status).toBe(200);
    expect(seen.queries.filter((q) => !hasLocationIlike(q)).length).toBe(0);
  });
});
