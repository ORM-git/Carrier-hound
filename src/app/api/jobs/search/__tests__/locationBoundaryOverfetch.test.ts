// 17 Dec: the pool clause is `location.ilike.%sf%`, a substring prefilter, so an "sf" filter also returns Mansfield.
// The row match that fixes that already existed, but it ran AFTER the page was cut: a San Francisco page of 25 came
// back as the handful of rows that survived, and the relaxation ladder then filled the rest from other places. These
// tests pin the two things that make the fix real: the page still fills, from San Francisco rows only, and the
// windowed branch's failures carry the header every other 503 on this route carries.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rows: [] as any[],
  error: null as any,
  queries: 0,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          if (table.startsWith("jobs")) {
            state.queries++;
            if (state.error) return Promise.resolve({ data: null, count: null, error: state.error }).then(res);
            return Promise.resolve({ data: state.rows, count: state.rows.length, error: null }).then(res);
          }
          return Promise.resolve({ data: [], count: 0, error: null }).then(res);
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

const ISO = "2026-12-17T10:00:00.000Z";
const row = (id: string, location: string) => ({
  id,
  title: "Engineer",
  company: `Employer ${id}`,
  company_id: null,
  location,
  remote: false,
  remote_scope: null,
  remote_eligibility: null,
  job_type: "full-time",
  salary_text: null,
  salary_min: null,
  salary_max: null,
  salary_period: null,
  currency: null,
  first_seen_at: ISO,
  last_seen_at: ISO,
  posted_at: ISO,
  created_at: ISO,
  status: "active",
  is_active: true,
  category: "engineering",
  country: "United States",
  country_code: "US",
  verified: true,
  apply_url: "https://example.invalid/apply",
  logo_url: null,
  description: "Build things.",
  skills: [],
});

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.error = null;
  state.queries = 0;
  // The measured shape of the defect: the substring prefilter returns Mansfield far more often than San Francisco.
  state.rows = [
    ...Array.from({ length: 40 }, (_, i) => row(`m-${i}`, "Mansfield, TX")),
    ...Array.from({ length: 20 }, (_, i) => row(`sf-${i}`, "San Francisco, CA")),
  ];
});
afterEach(() => {
  state.rows = [];
});

describe("a San Francisco page fills from San Francisco rows", () => {
  it("keeps the page full and serves no Mansfield row", async () => {
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=10&location=San%20Francisco&country=US"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(10);
    const locations = body.jobs.map((j: any) => String(j.location || ""));
    expect(locations.some((l: string) => /mansfield/i.test(l))).toBe(false);
    expect(locations.every((l: string) => /san francisco/i.test(l))).toBe(true);
  }, 20000);

  it("serves a Washington DC page without Didcot or a bare 'dc' row", async () => {
    state.rows = [
      ...Array.from({ length: 12 }, (_, i) => row(`d-${i}`, "Didcot, UK")),
      ...Array.from({ length: 8 }, (_, i) => row(`dc-${i}`, "Washington, DC")),
    ];
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=5&location=Washington%20DC&country=US"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(5);
    expect(body.jobs.every((j: any) => /washington/i.test(String(j.location || "")))).toBe(true);
  }, 20000);

  it("answers a failed first window with the header the page reads for its reason", async () => {
    state.error = { message: "boom", code: "XX000" };
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=10&location=San%20Francisco"));
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    const body = await res.json();
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
  }, 20000);
});
