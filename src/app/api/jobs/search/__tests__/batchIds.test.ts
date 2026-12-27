// The bounded batch read: one request for a set of job ids, with a hard cap.
//
// src/components/tracker/TrackerPageInner.tsx used to draw its badges from one single-id read per tracked row - up to 60 requests on one
// page load, and no badge at all past 60 because every badge cost a request. The route now answers `ids=` as one
// bounded read. Two things are pinned here: the batch returns the same rows a single read would, and a request above
// the cap is refused rather than truncated, so a caller can never believe it read a set it did not.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) =>
        filters.every(([c, v]) => (Array.isArray(v) ? v.includes(r[c]) : r[c] === v)));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => Promise.resolve(run()).then(res);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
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

const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
const row = (n: number) => ({
  id: id(n), title: `Engineer ${n}`, company: `Company ${n}`, location: "Remote",
  category: "engineering", remote: true, remote_scope: "remote", remote_eligibility: null, country_code: "IN",
  job_type: "full-time", verified: true, posted_at: new Date().toISOString(),
  created_at: new Date().toISOString(), first_seen_at: new Date().toISOString(),
  salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null,
  top_keywords: [], company_id: `co_${n}`, status: "active", is_active: true,
  description: "", skills: [], apply_url: "", companies: { name: `Company ${n}`, logo_url: null },
});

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
  state.tables = { jobs: [row(1), row(2), row(3), row(4)], jobs_public: [], subscriptions: [] };
});

describe("ids= reads a bounded set in one request", () => {
  it("returns exactly the rows it named, and no not-found marker", async () => {
    const res = await search(req(`http://localhost/api/jobs/search?ids=${id(1)},${id(3)}`, "tok-free"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.jobs.map((j: any) => j.id).sort()).toEqual([id(1), id(3)].sort());
    expect(json.totalCount).toBe(2);
    // The single-id marker means "this one id does not exist". A set that resolved is not that.
    expect(json.jobLookup ?? null).toBeNull();
  });

  it("answers an empty list when none of the ids exist, without a not-found marker", async () => {
    const json = await (await search(req(`http://localhost/api/jobs/search?ids=${id(90)},${id(91)}`, "tok-free"))).json();
    expect(json.jobs).toEqual([]);
    expect(json.jobLookup ?? null).toBeNull();
  });

  it("refuses a batch above the cap instead of truncating it", async () => {
    const tooMany = Array.from({ length: 61 }, (_, i) => id(100 + i)).join(",");
    const res = await search(req(`http://localhost/api/jobs/search?ids=${tooMany}`, "tok-free"));
    expect(res.status).toBe(400);
    const json = await res.json();
    // The cap travels in the message: an error body is { error } plus sanctioned extras, and a caller still learns
    // both numbers it needs - how many it sent, and what the maximum is.
    expect(String(json.error)).toContain("61");
    expect(String(json.error)).toContain("60");
    expect(json.maxIds ?? null).toBeNull();
    // Refused means nothing was read: a truncated answer would have looked like a complete one.
    expect(json.jobs ?? null).toBeNull();
  });

  it("accepts a batch at the cap", async () => {
    const atCap = Array.from({ length: 60 }, (_, i) => id(100 + i)).join(",");
    const res = await search(req(`http://localhost/api/jobs/search?ids=${atCap}`, "tok-free"));
    expect(res.status).toBe(200);
  });

  it("refuses a batch with a member that is not a job id", async () => {
    const res = await search(req(`http://localhost/api/jobs/search?ids=${id(1)},not-a-uuid`, "tok-free"));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("UUID");
    expect(json.maxIds ?? null).toBeNull();
  });
});
