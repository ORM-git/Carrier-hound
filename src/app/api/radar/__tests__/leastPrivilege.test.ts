// Audit pass 1: /api/radar and /api/jobs/suggest read jobs_public with the anon key. The service role is kept only
// for radar's ingest_runs.finished_at. Bodies below are the exact responses of the previous service-role code.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as { key: string; table: string; columns: string }[],
  countError: null as null | { message: string },
  suggestError: null as null | { message: string },
}));

const JOBS = [
  { id: "a", title: "Backend Engineer", company: "Verified Employer", location: "Bangalore", country_code: "IN", remote_scope: null, remote_eligibility: null, verified: true },
  { id: "b", title: "backend engineer", company: "Verified Employer", location: "Remote worldwide", country_code: null, remote_scope: "remote", remote_eligibility: "worldwide", verified: false },
  { id: "c", title: "Backend Lead", company: "Verified Employer", location: null, country_code: null, remote_scope: null, remote_eligibility: null, verified: false },
];

// Grants as in the migrations: anon reads jobs_public only; service_role also reads ingest_runs.
vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string) => ({
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
    from: (table: string) => {
      const denied = table !== "jobs_public" && key !== "service-fixture" ? { message: "permission denied" } : null;
      let head = false;
      const b: any = new Proxy({}, {
        get: (_t, p) => {
          if (p === "select") return (columns: string, o?: any) => { head = Boolean(o?.head); h.calls.push({ key, table, columns }); return b; };
          if (p === "maybeSingle") return async () => denied ? { data: null, error: denied } : { data: { finished_at: "2026-12-01T00:00:00Z" }, error: null };
          if (p === "then") return (res: any) => {
            const error = denied || (head ? h.countError : h.suggestError);
            return res(error ? { data: null, count: null, error } : { data: head ? null : JOBS, count: JOBS.length, error: null });
          };
          return () => b;
        },
      });
      return b;
    },
  }),
}));
vi.mock("@/lib/api/sharedRateLimit", () => ({ checkSharedRateLimit: async () => ({ allowed: true, retryAfter: 0 }) }));
vi.mock("@/lib/monitoring/sentryErrorReporter", () => ({ reportRequestErrorToSentry: () => {} }));

const radar = async () => {
  const { GET } = await import("@/app/api/radar/route");
  return GET(new Request("https://fixture.invalid/api/radar"));
};
const suggest = async (q = "back") => {
  const { GET } = await import("@/app/api/jobs/suggest/route");
  return GET(new Request(`https://fixture.invalid/api/jobs/suggest?q=${q}`));
};

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  h.calls.length = 0;
  h.countError = h.suggestError = null;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixture.invalid");
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-fixture");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-fixture");
});

// Captured from the service-role route at main 37a904d4 over this same fixture.
const RADAR_BODY = '{"header":{"totalActive":3,"totalVerified":1,"dataAsOf":"2026-12-01T00:00:00Z"},"cities":[{"id":"blr","name":"Bangalore","countryCode":"IN","region":"asia_pac","coordinates":[77.5946,12.9716],"totalCount":1,"verifiedCount":1,"topCompanies":[]}],"countries":{"IN":{"total":1,"verified":1,"name":"India","coordinates":[78.9629,20.5937]}},"worldwideRemote":{"id":"worldwide-remote","name":"Worldwide Remote","totalCount":1,"verifiedCount":0,"topCompanies":[]},"unlocated":{"id":"unlocated","name":"Unlocated","totalCount":1,"verifiedCount":0}}';

describe("/api/radar", () => {
  it("returns the same body and headers, using the service role for ingest_runs.finished_at only", async () => {
    const res = await radar();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=300, stale-while-revalidate=600");
    expect(await res.text()).toBe(RADAR_BODY);
    expect(h.calls.filter((c) => c.key === "service-fixture")).toEqual([{ key: "service-fixture", table: "ingest_runs", columns: "finished_at" }]);
    expect(h.calls.filter((c) => c.table === "jobs_public").every((c) => c.key === "anon-fixture")).toBe(true);
  });

  it.each(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"])("fails closed without %s, even with a service key", async (name) => {
    vi.stubEnv(name, "");
    const res = await radar();
    expect([res.status, await res.json()]).toEqual([500, { error: "Supabase credentials not configured" }]);
    expect(h.calls).toEqual([]);
  });

  it("a refused count is a 500, never a cached empty radar", async () => {
    h.countError = { message: "permission denied" };
    const res = await radar();
    expect([res.status, await res.json()]).toEqual([500, { error: "Failed to count jobs: permission denied" }]);
    h.countError = null;
    expect((await radar()).headers.get("x-cache")).toBe("MISS");
  });
});

describe("/api/jobs/suggest", () => {
  it("returns the same body with the anon key only", async () => {
    const res = await suggest();
    expect([res.status, await res.text()]).toEqual([200, '{"suggestions":["Backend Engineer","Backend Lead"]}']);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(h.calls).toEqual([{ key: "anon-fixture", table: "jobs_public", columns: "title" }]);
    expect(readFileSync("src/app/api/jobs/suggest/route.ts", "utf8")).not.toMatch(/SERVICE_(ROLE_)?KEY/);
  });

  it("keeps the 400 and 503 shapes, and fails closed without the anon key", async () => {
    const bad = await suggest("x");
    expect([bad.status, await bad.json()]).toEqual([400, { error: "Query must be 2-40 characters." }]);
    h.suggestError = { message: "permission denied" };
    const denied = await suggest();
    expect([denied.status, await denied.json()]).toEqual([503, { error: "Suggestions unavailable." }]);
    h.suggestError = null;
    h.calls.length = 0;
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    const missing = await suggest();
    expect([missing.status, await missing.json()]).toEqual([503, { error: "Suggestions unavailable." }]);
    expect(h.calls).toEqual([]);
  });
});
