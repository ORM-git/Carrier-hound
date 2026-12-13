import { COMPANY_FILTER_REQUIRES_PRO } from "@/lib/jobs/companyFilterGate";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// A paying user's company filter returned 503 with "Couldn't load jobs" for every company, real or invented. The
// Pro-only branch added `.or('company.ilike.%X%,company_slug.ilike.%X%')` against public.jobs, which has no
// company_slug column (it lives on job_postings, and jobs_public exposes it as a NULL literal). PostgREST rejected
// the unknown column and the route's catch answered its degraded 503 body. Guests never entered the branch, which
// is why only Pro saw it.
//
// These tests pin the filter the route builds, because a mocked client will happily "answer" a column that does not
// exist: the only way to catch this shape from a unit test is to assert on the emitted filter itself.

const seen = vi.hoisted(() => ({ filters: [] as string[], ilikes: [] as Array<[string, string]> }));

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: [{ id: "j1", title: "Support Engineer", company: "Particle41", category: "customer-support", posted_at: new Date().toISOString(), verified: true, is_active: true, status: "active" }], count: 1, error: null }).then(res, rej);
        if (prop === "select") return () => b;
        if (prop === "or") return (expr: string) => (seen.filters.push(expr), b);
        if (prop === "ilike") return (col: string, val: string) => (seen.ilikes.push([col, val]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async () => ({ data: { user: { id: "u-pro" } }, error: null }),
      getSession: async () => ({ data: { session: { access_token: "tok" } }, error: null }),
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => ({ isPro: true }),
}));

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

beforeEach(() => { seen.filters = []; seen.ilikes = []; });

const PRO = { Authorization: "Bearer tok" };

describe("the Pro company filter", () => {
  it("filters on the column jobs actually has, and never asks for company_slug", async () => {
    const res = await search(new Request("https://x.test/api/jobs/search?company=Particle41&pageSize=5", { headers: PRO }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(Array.isArray(body.jobs)).toBe(true);
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.degraded).toBeUndefined();

    // The regression: company_slug does not exist on jobs, so asking for it 503s every Pro company filter.
    expect(seen.filters.join(" | ")).not.toContain("company_slug");
    expect(seen.ilikes.some(([col, val]) => col === "company" && val.includes("Particle41"))).toBe(true);
  });

  it("still answers a company that has no rows instead of failing", async () => {
    const res = await search(new Request("https://x.test/api/jobs/search?company=zzqxnonexistent&pageSize=5", { headers: PRO }));
    expect(res.status).toBe(200);
    expect(seen.filters.join(" | ")).not.toContain("company_slug");
  });

  // The guest case is a refusal now (owner, 13 Dec 15:04). This file's mock answers every token as one Pro
  // reader, so it cannot also produce a Free-tier case - the tier gate itself is companyFilterPlanGate's subject.
  it("a guest request is refused rather than answered", async () => {
    const res = await search(new Request("https://x.test/api/jobs/search?company=Particle41&pageSize=5"));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("AUTH_REQUIRED");
  });
});
