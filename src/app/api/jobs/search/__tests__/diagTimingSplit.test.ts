import { describe, it, expect, vi, beforeAll } from "vitest";

// Row 17: a search request costs ~1.1-1.7 s of fixed per-request work before the search itself does anything, and the
// split between that and the query could only be read in a server log. The route already has an x-jobs-diag header
// behind ?diag=1, so the two numbers the search_timing line logs (preQueryMs, queryAndShapeMs) belong there too.
//
// These tests pin that the header carries them, because a header is the only place an outside caller can see the split.

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: [{ id: "j1", title: "Support Engineer", company: "Particle41", category: "customer-support", posted_at: new Date().toISOString(), verified: true, is_active: true, status: "active" }], count: 1, error: null }).then(res, rej);
        if (prop === "select" || prop === "or" || prop === "ilike" || prop === "eq" || prop === "not" || prop === "gte" || prop === "lte" || prop === "order" || prop === "range" || prop === "limit") return () => b;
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

function diagOf(res: Response): any {
  const raw = res.headers.get("X-Jobs-Diag");
  return raw ? JSON.parse(decodeURIComponent(raw)) : null;
}

describe("the ?diag=1 header", () => {
  it("carries the fixed-work / query split the search_timing log line records", async () => {
    const res = await search(new Request("https://x.test/api/jobs/search?q=engineer&pageSize=5&diag=1"));
    expect(res.status).toBe(200);

    const diag = diagOf(res);
    expect(diag).not.toBeNull();
    expect(typeof diag.preQueryMs).toBe("number");
    expect(typeof diag.queryAndShapeMs).toBe("number");
    expect(typeof diag.totalMs).toBe("number");
    expect(diag.preQueryMs).toBeGreaterThanOrEqual(0);
    expect(diag.queryAndShapeMs).toBeGreaterThanOrEqual(0);
    expect(diag.totalMs).toBe(diag.preQueryMs + diag.queryAndShapeMs);
    // The facts that were already on the header stay there.
    expect(diag.hasServiceKey).toBe(true);
    expect(diag.queryShape).toBe("page-1-keyset");
  });

  it("sends no header at all when the param is absent", async () => {
    const res = await search(new Request("https://x.test/api/jobs/search?q=engineer&pageSize=5"));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Jobs-Diag")).toBeNull();
  });
});
