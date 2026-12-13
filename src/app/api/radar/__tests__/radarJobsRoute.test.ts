import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as any[],
  error: null as any,
  table: "",
  selectCols: "",
  selectOpts: null as any,
  ors: [] as string[],
  eqs: [] as Array<[string, any]>,
  range: null as any,
  isPro: false,
  user: { id: "user-1" } as any,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: h.user }, error: null }) },
    from: (table: string) => {
      h.table = table;
      const q: any = {};
      q.select = (cols: string, opts?: any) => {
        h.selectCols = cols;
        h.selectOpts = opts ?? null;
        return q;
      };
      q.or = (expr: string) => {
        h.ors.push(expr);
        return q;
      };
      q.eq = (col: string, val: any) => {
        h.eqs.push([col, val]);
        return q;
      };
      q.order = () => q;
      q.range = (a: number, b: number) => {
        h.range = [a, b];
        return q;
      };
      q.then = (resolve: any) =>
        Promise.resolve(h.error ? { data: null, error: h.error } : { data: h.rows, error: null }).then(resolve);
      return q;
    },
  }),
}));

vi.mock("@/lib/monitoring/tracing", () => ({ withRouteSpan: (_n: string, _r: any, fn: any) => fn() }));
// The route imports reportErrorToSentry; the old mock exported a different name, so the error path would have thrown
// inside its own catch. Pinned here because the service-key case is the first test that reaches it.
const sentry = vi.hoisted(() => ({ reported: [] as unknown[] }));
vi.mock("@/lib/monitoring/sentryErrorReporter", () => ({
  reportErrorToSentry: (err: unknown) => { sentry.reported.push(err); },
  reportRequestErrorToSentry: vi.fn(),
}));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => ({ isPro: h.isPro }),
}));

import { GET } from "../jobs/route";
import { radarCityBucket } from "@/lib/geo/radarCityBucket";

const row = {
  id: "job-1",
  title: "Senior Engineer",
  company: "Acme",
  location: "Oakland, CA",
  country_code: "US",
  remote_scope: "onsite",
  remote_eligibility: "unrestricted",
  job_type: "full_time",
  salary_text: "$180k",
  verified: true,
  source_type: "ats",
  apply_url: "https://acme.test/jobs/1",
  posted_at: "2026-12-01T00:00:00Z",
  discovered_at: "2026-12-02T00:00:00Z",
  last_seen_at: "2026-12-10T00:00:00Z",
  seniority: "senior",
  category: "software",
};

function call(qs: string, token?: string) {
  return GET(
    new Request(`http://localhost/api/radar/jobs?${qs}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
  );
}


describe("the per-IP limiter on this route", () => {
  const KEY = "__cmRateLimitStore";
  const g = globalThis as unknown as Record<string, unknown>;
  afterEach(() => { delete g[KEY]; });

  it("answers 429 with Retry-After on the 61st request from one IP in a minute", async () => {
    const counts = new Map<string, number>();
    g[KEY] = async (key: string, max: number) => {
      const n = (counts.get(key) || 0) + 1;
      counts.set(key, n);
      return { allowed: n <= max, retryAfter: n <= max ? 0 : 30 };
    };
    const one = (ip: string) =>
      GET(new Request("http://localhost/api/radar/jobs?city=Tel%20Aviv&pageSize=12", {
        headers: { "cf-connecting-ip": ip },
      }));

    for (let i = 1; i <= 60; i++) {
      expect((await one("203.0.113.9")).status).not.toBe(429);
    }
    const denied = await one("203.0.113.9");
    expect(denied.status).toBe(429);
    expect(Number(denied.headers.get("Retry-After"))).toBeGreaterThan(0);
    // a different caller is unaffected
    expect((await one("198.51.100.4")).status).not.toBe(429);
  }, 60000);

  // A store outage must not become an error page. The shared store reports it as allowed:false with
  // source "unavailable" - not as a throw - so the route has to read that as "nothing was counted".
  it("serves the page when the store reports itself unavailable", async () => {
    g[KEY] = async () => ({ allowed: false, retryAfter: 30, source: "unavailable" });
    const res = await GET(new Request("http://localhost/api/radar/jobs?city=Tel%20Aviv&pageSize=12", {
      headers: { "cf-connecting-ip": "203.0.113.9" },
    }));
    expect(res.status).not.toBe(429);
    expect(res.status).toBe(200);
  });
});

beforeEach(() => {
  h.rows = [row];
  h.error = null;
  h.table = "";
  h.selectCols = "";
  h.selectOpts = null;
  h.ors = [];
  h.eqs = [];
  h.range = null;
  h.isPro = false;
  h.user = { id: "user-1" };
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
});

describe("the service key is required, not assumed", () => {
  it("names SUPABASE_SERVICE_ROLE_KEY instead of falling back to the anon key", async () => {
    sentry.reported.length = 0;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key-that-cannot-read-jobs";
    const res = await call("city=sf-bay");
    expect(res.status).toBe(503);
    // The anon key cannot read public.jobs, so the old fallback let checkRequiredEnv pass on a key that could not do
    // the job and the failure arrived later as a permission error. The error now names the variable that is missing.
    const reported = sentry.reported.map((e: any) => String(e?.message ?? e)).join(" | ");
    expect(reported).toContain("SUPABASE_SERVICE_ROLE_KEY");
  });
});

describe("radar city bucket", () => {
  it("matches the pin's bucket: the display name plus word-bounded aliases", () => {
    const bucket = radarCityBucket("sf-bay");
    expect(bucket?.name).toBe("San Francisco");
    expect(bucket?.orFilter).toContain("location.ilike.%San Francisco%");
    // Aliases are word-bounded so a short one cannot match an unrelated city name.
    expect(bucket?.orFilter).toContain("location.imatch.\\ysf\\y");
    expect(bucket?.orFilter).toContain("location.imatch.\\ybay area\\y");
    expect(bucket?.orFilter).not.toContain("location.ilike.%sf%");
  });

  it("resolves by display name as well as by id, and rejects anything unknown", () => {
    expect(radarCityBucket("San Francisco")?.id).toBe("sf-bay");
    expect(radarCityBucket("Nowhere")).toBeNull();
  });
});

describe("GET /api/radar/jobs", () => {
  it("filters on the base table, never on the masked view, and asks for no count", async () => {
    const res = await call("city=sf-bay");
    expect(res.status).toBe(200);
    expect(h.table).toBe("jobs");
    // The masked view is what broke the drawer: location is '' there for every non-paying reader.
    expect(h.table).not.toBe("jobs_public");
    expect(h.selectOpts).toBeNull();
    expect(h.selectCols).toContain("location");
    expect(h.ors[0]).toContain("source_type.neq.jobspy");
    expect(h.ors.join(" ")).toContain("location.imatch.\\ysf\\y");
    expect(h.eqs).toContainEqual(["is_active", true]);
    expect(h.eqs).toContainEqual(["status", "active"]);
    // pageSize + 1 so hasNextPage needs no count.
    expect(h.range).toEqual([0, 10]);
  });

  it("masks company, salary, apply link and location for a viewer who is not paying", async () => {
    const res = await call("city=sf-bay");
    const body = await res.json();
    expect(body.jobs[0].company).toBe("Verified Employer");
    expect(body.jobs[0].salaryText).toBeNull();
    expect(body.jobs[0].applyUrl).toBeNull();
    // The pin the reader clicked, not a location the view would have hidden.
    expect(body.jobs[0].location).toBe("San Francisco");
    expect(body.isPaid).toBe(false);
  });

  it("returns the real row to a paying viewer", async () => {
    h.isPro = true;
    const res = await call("city=sf-bay", "token");
    const body = await res.json();
    expect(body.jobs[0].company).toBe("Acme");
    expect(body.jobs[0].salaryText).toBe("$180k");
    expect(body.jobs[0].location).toBe("Oakland, CA");
    expect(body.isPaid).toBe(true);
  });

  it("reports hasNextPage from the extra row", async () => {
    h.rows = Array.from({ length: 11 }, (_, i) => ({ ...row, id: `job-${i}` }));
    const body = await (await call("city=sf-bay")).json();
    expect(body.jobs).toHaveLength(10);
    expect(body.hasNextPage).toBe(true);
  });

  it("carries the drawer's filters as one predicate each", async () => {
    await call("city=sf-bay&country=us&category=software&remote=true&internship=true&verified=true");
    const all = h.ors.join(" | ");
    // The chip is the stored category, the same predicate the feed uses. It used to be `category.ilike.%software%`
    // ORed with a title substring, which is the defect #1953 and #1964 removed from the feed.
    expect(all).toContain("category.in.(software");
    expect(all).not.toContain("title.ilike.%software%");
    expect(all).toContain("remote_scope.eq.worldwide");
    expect(all).toContain("job_type.eq.internship");
    expect(h.eqs).toContainEqual(["country_code", "US"]);
    expect(h.eqs).toContainEqual(["verified", true]);
  });

  it("answers a chip with its stored category, never with a title substring", async () => {
    await call("city=sf-bay&category=healthcare");
    const all = h.ors.join(" | ");
    expect(all).toContain("category.in.(healthcare");
    // The word "health" is what made "Policy Design Lead, Health" answer the healthcare chip on the feed.
    expect(all).not.toContain("title.ilike.%health%");
  });

  it("keeps a chip that has no stored value populated by phrase, exactly as the feed does", async () => {
    await call("city=sf-bay&category=cyber-security");
    const all = h.ors.join(" | ");
    expect(all).toContain("title.ilike.%security%");
    expect(all).not.toContain("category.ilike.%cyber-security%");
  });

  it("refuses an unknown city without touching the database", async () => {
    const res = await call("city=Atlantis");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("UNKNOWN_CITY");
    expect(typeof body.error).toBe("string");
    expect(body).not.toHaveProperty("jobs");
    expect(h.table).toBe("");
  });

  it("answers a failed read with an error body, never a payload a client could render as a feed", async () => {
    h.error = { message: "boom" };
    const res = await call("city=sf-bay");
    expect(res.status).toBe(503);
    const body = await res.json();
    // docs/error-shape.md: an error body is { error } plus sanctioned extras. No jobs key.
    expect(typeof body.error).toBe("string");
    expect(body.error.length).toBeGreaterThan(0);
    expect(body).not.toHaveProperty("jobs");
    expect(body).not.toHaveProperty("degraded");
  });
});
