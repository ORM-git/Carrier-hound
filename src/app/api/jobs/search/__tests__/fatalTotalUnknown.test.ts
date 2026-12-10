// Owner 10 Dec: a failed request may not answer "0 jobs". The outer catch is the last failure body on this route
// and it was still claiming a total, so a crash reached the wire as a confirmed zero. Same rule as the degraded
// bodies (#1616): no total is known there, so none is claimed. A genuine empty answer is a 200 and keeps its zero.
import { describe, expect, it, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  failFatal: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return () => b;
        if (prop === "order" || prop === "limit" || prop === "or" || prop === "gte" || prop === "in") return () => b;
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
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

// The fatal path: an unguarded read in the handler throws, and the route's outer catch answers it.
vi.mock("@/lib/jobs/displayScore", async (orig) => {
  const actual = await orig<typeof import("@/lib/jobs/displayScore")>();
  return {
    ...actual,
    loadDisplayScoreAnswers: async (...args: any[]) => {
      if (state.failFatal) throw new Error("injected fatal error");
      return (actual.loadDisplayScoreAnswers as any)(...args);
    },
  };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const mk = (n: number) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, title: `Role ${n}`, company: "Acme", location: "Remote",
  category: "engineering", remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: true,
  posted_at: new Date(Date.UTC(2026, 11, 8, 12, 0) - n * 3600e3).toISOString(), created_at: new Date().toISOString(),
  top_keywords: [], company_id: "co_1", status: "active", is_active: true,
});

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
  state.failFatal = false;
  state.tables = { jobs: [mk(1), mk(2), mk(3)], jobs_public: [mk(1), mk(2), mk(3)], subscriptions: [] };
});

const get = (qs: string) => search(new Request(`http://localhost/api/jobs/search?${qs}`));

describe("a crashed search carries no total", () => {
  it("the outer catch answers 500 with totalCount null, never 0", async () => {
    state.failFatal = true;
    const res = await get("pageSize=4");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.jobs).toEqual([]);
    expect(body.totalCount).toBeNull();
  });

  it("a healthy request is untouched", async () => {
    const res = await get("pageSize=4");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.totalCount).toBeGreaterThan(0);
  });

});
