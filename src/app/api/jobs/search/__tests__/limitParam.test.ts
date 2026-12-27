// `limit` was ignored: the route read only `pageSize`, so `?limit=1` and `?limit=25` served byte-identical bodies
// (measured in production: both 19,793 bytes). Every reader got the default 25 rows whatever they asked for.
// The public API and docs/privacy-smoke-checklist.md use `?limit=`, so the requested page size has to reach the read.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as any[] }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          const rows = table.startsWith("jobs") ? state.rows.map((r) => ({ ...r })) : [];
          return Promise.resolve({ data: rows, count: null, error: null }).then(res);
        };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;

const row = (id: string, postedAt: string) => ({
  id, title: "Mechanical Engineer", company: "Verified Employer", location: "Nashik, Maharashtra, India",
  posted_at: postedAt, created_at: postedAt, first_seen_at: postedAt, is_active: true, status: "active",
  source: "greenhouse", source_type: "ats", country_code: "IN", category: "engineering",
  job_type: "full-time", remote: false, verified: true, description: "",
});

const BASE = "http://localhost/api/jobs/search";

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

afterAll(() => {
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});

beforeEach(() => {
  state.rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`, `2026-12-16T10:${String(i).padStart(2, "0")}:00+00:00`));
});

describe("the requested page size reaches the read", () => {
  it("limit=1 and limit=25 serve different numbers of rows, not the same body", async () => {
    const one = await (await GET(new Request(BASE + "?limit=1"))).json();
    const twentyFive = await (await GET(new Request(BASE + "?limit=25"))).json();
    expect(one.jobs.length).toBe(1);
    expect(twentyFive.jobs.length).toBe(25);
  }, 20000);

  it("limit=5 serves five rows", async () => {
    const body = await (await GET(new Request(BASE + "?limit=5"))).json();
    expect(body.jobs.length).toBe(5);
  }, 20000);

  it("the default is still 25 when neither parameter is given, and an explicit pageSize still wins", async () => {
    const bare = await (await GET(new Request(BASE))).json();
    expect(bare.jobs.length).toBe(25);
    const both = await (await GET(new Request(BASE + "?pageSize=3&limit=25"))).json();
    expect(both.jobs.length).toBe(3);
  }, 20000);
});
