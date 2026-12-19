// Owner, 19 Dec 2026: a filtered reader's pool read was cut at the 1800ms budget while the database answered the same
// query in 131.9ms. The gap is the route - two arms fetching 1000 rows each, merged and parsed on the edge worker, to
// fill a 25-card page. These pin what each arm asks for, and that the env knob moves it without a new cut.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ ranges: [] as Array<[number, number]> }));

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          const row = {
            id: "j1", title: "Backend Engineer", company: "Fixture Co", location: "Bengaluru, India",
            country_code: "IN", country: "India", category: "engineering", remote: false,
            posted_at: new Date().toISOString(), created_at: new Date().toISOString(),
            salary_min: 900000, salary_max: 1200000, currency: "INR", salary_period: "yearly",
            job_type: "full-time", status: "active", is_active: true, description: "x",
          };
          return (res: any, rej: any) => Promise.resolve({ data: [row], error: null }).then(res, rej);
        }
        if (prop === "range") return (from2: number, to: number) => (state.ranges.push([from2, to]), b);
        if (prop === "abortSignal") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-pool", email: "u@example.com", user_metadata: {} } }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => null }));

let GET: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

afterAll(() => { delete process.env.RECOMMENDED_POOL_ROWS; });

async function poolRange(): Promise<[number, number] | undefined> {
  state.ranges.length = 0;
  await GET(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=10", {
    headers: { Authorization: "Bearer tok" },
  }));
  // The pool read is the widest range this request asks for; a page read is pageSize + 1.
  return state.ranges.filter(([, to]) => to > 20).sort((a, b) => b[1] - a[1])[0];
}

describe("the pool asks for a bounded number of rows per arm", () => {
  it("defaults to 400 rows, not 1000", async () => {
    const range = await poolRange();
    expect(range).toBeTruthy();
    expect(range![1]).toBe(399);
  });

  it("follows RECOMMENDED_POOL_ROWS when the walker needs a bigger pool to fill a page", async () => {
    process.env.RECOMMENDED_POOL_ROWS = "600";
    const range = await poolRange();
    expect(range![1]).toBe(599);
  });

  it("never exceeds the pool the rest of the route assumes", async () => {
    process.env.RECOMMENDED_POOL_ROWS = "5000";
    const range = await poolRange();
    expect(range![1]).toBe(999);
  });

  it("never asks for less than a page can use", async () => {
    process.env.RECOMMENDED_POOL_ROWS = "1";
    const range = await poolRange();
    expect(range![1]).toBe(99);
  });
});
