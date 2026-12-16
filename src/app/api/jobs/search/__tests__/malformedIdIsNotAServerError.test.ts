// A malformed id is not a server error.
//
// jobs.id is a uuid column, so asking the database for a non-UUID is a query error. The single-id path answered that
// error as 503 "degraded" (measured 17 Dec on build bf6a53a0d144: /api/jobs/search?id=not-a-uuid, 503 in 3.1s), and a
// 503 is the one answer that tells the page to try again - so a reader who arrived with a truncated or hand-edited
// link retried a request that can never succeed instead of being told the job is gone.
//
// The Supabase mock below rejects a non-UUID id on the `id` filter the way Postgres does ("invalid input syntax for
// type uuid"), so the guard is proved against the shape that produced the 503 rather than against a happy path.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  idQueries: [] as unknown[],
}));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      for (const [column, value] of filters) {
        if (column === "id") {
          state.idQueries.push(value);
          // Postgres answers a non-UUID for a uuid column with this error, not with an empty result.
          const sent = Array.isArray(value) ? value : [value];
          const bad = sent.find((candidate) => typeof candidate === "string" && !UUID.test(candidate));
          if (bad !== undefined) {
            return { data: null, count: null, error: { message: "invalid input syntax for type uuid: " + bad } };
          }
        }
      }
      const data = (state.tables[table] || []).filter((r) =>
        filters.every(([c, v]) => (Array.isArray(v) ? v.includes(r[c]) : r[c] === v)));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => Promise.resolve(run()).then(res);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => {
          const out = run();
          return { data: out.error ? null : (out.data as any[])[0] ?? null, error: out.error };
        };
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        const user = state.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const LIVE_ID = "33333333-3333-4333-8333-333333333333";
const BASE = {
  id: LIVE_ID, title: "Senior Engineer", company: "Acme Corp", location: "Bengaluru, India",
  category: "engineering", remote: false, remote_scope: null, remote_eligibility: null, country_code: "IN",
  job_type: "full-time", verified: true, posted_at: new Date().toISOString(),
  created_at: new Date().toISOString(), first_seen_at: new Date().toISOString(),
  salary_min: 120000, salary_max: 150000, currency: "INR", salary_period: "year", salary_text: "INR 12L",
  top_keywords: ["TypeScript"], company_id: "co_1", status: "active", is_active: true,
  description: "PAID DESCRIPTION", skills: ["SQL"], apply_url: "https://acme.invalid/apply",
  companies: { name: "Acme Corp", logo_url: null },
};

const req = (url: string, token?: string) => new Request(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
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

beforeEach(() => {
  state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
  state.tables = { jobs: [{ ...BASE }], jobs_public: [], subscriptions: [] };
  state.idQueries = [];
});

describe("a malformed job id is answered, not served as a server error", () => {
  it("answers the definitive not-found marker instead of a 503", async () => {
    const res = await search(req("http://localhost/api/jobs/search?id=not-a-uuid", "tok-free"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.jobs).toEqual([]);
    expect(json.jobLookup).toBe("not-found");
    // The shape that produced the 503 in production, pinned: degraded is what made the page retry.
    expect(json.degraded ?? false).toBe(false);
  });

  it("never sends a non-UUID to the database", async () => {
    await search(req("http://localhost/api/jobs/search?id=not-a-uuid", "tok-free"));
    expect(state.idQueries).toEqual([]);
  });

  it("still reads a well-formed id, so the guard is not a blanket refusal", async () => {
    const res = await search(req(`http://localhost/api/jobs/search?id=${LIVE_ID}`, "tok-free"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.jobs).toHaveLength(1);
    // The single-id read is the batch read with one id, so the id travels as a one-element set.
    expect(state.idQueries).toEqual([[LIVE_ID]]);
  });

  it("still answers not-found for a well-formed id that has no row", async () => {
    const json = await (await search(req("http://localhost/api/jobs/search?id=55555555-5555-4555-8555-555555555555", "tok-free"))).json();
    expect(json.jobs).toEqual([]);
    expect(json.jobLookup).toBe("not-found");
  });
});
