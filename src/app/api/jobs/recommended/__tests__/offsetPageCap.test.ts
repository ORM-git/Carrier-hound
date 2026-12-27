// A bare page number past MAX_OFFSET_PAGE is refused by /api/jobs/recommended exactly as /api/jobs/search refuses it
// (26 Dec): same bound, same no-cursor condition, a 400 before any read. A request that carries a cursor is unaffected.
import { describe, it, expect, vi, beforeAll } from "vitest";

const AUTH = { Authorization: "Bearer tok-in" };

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: [], count: 0, error: null }).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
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

let recommended: (r: Request) => Promise<Response>;
let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  recommended = (await import("@/app/api/jobs/recommended/route")).GET;
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

const call = async (route: (r: Request) => Promise<Response>, path: string) => {
  const res = await route(new Request(`https://x.test${path}`, { headers: AUTH }));
  return { status: res.status, body: await res.json().catch(() => null) };
};

describe("the recommended route bounds a bare page number", () => {
  it("refuses page=101 with no cursor before any read, and serves page=101 with a cursor", async () => {
    // Revert-first: delete the cap in recommended/route.ts and the first expectation fails - the route reads and answers.
    const refused = await call(recommended, "/api/jobs/recommended?page=101");
    expect(refused.status).toBe(400);
    expect(refused.body?.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
    expect(refused.body?.maxPage).toBe(100);

    const withCursor = await call(recommended, "/api/jobs/recommended?page=101&cursor=opaque");
    expect(withCursor.body?.code).not.toBe("OFFSET_PAGE_OUT_OF_RANGE");
  });
});

describe("search and recommended hold one bound", () => {
  it("both refuse the first page past the bound, both pass the last page inside it, and both name the same maxPage", async () => {
    const [recPast, searchPast] = await Promise.all([
      call(recommended, "/api/jobs/recommended?page=101"),
      call(search, "/api/jobs/search?category=engineering&page=101"),
    ]);
    expect(recPast.status).toBe(400);
    expect(searchPast.status).toBe(400);
    expect(recPast.body?.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
    expect(searchPast.body?.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
    expect(recPast.body?.maxPage).toBe(searchPast.body?.maxPage);

    const [recEdge, searchEdge] = await Promise.all([
      call(recommended, "/api/jobs/recommended?page=100"),
      call(search, "/api/jobs/search?category=engineering&page=100"),
    ]);
    expect(recEdge.body?.code).not.toBe("OFFSET_PAGE_OUT_OF_RANGE");
    expect(searchEdge.body?.code).not.toBe("OFFSET_PAGE_OUT_OF_RANGE");
  });
});
