/**
 * `dbreads` on the search route: how many queries one request issued.
 *
 * Added 21 Dec after the round-trip question could not be answered from outside the route: `db 205ms` against
 * `app 1.52s` on a one-row lookup said the time was not in the query, and nothing said how many round trips the request
 * made. A count is the one number here that does not depend on where it was measured - a duration is mostly distance to
 * the database, and the readers are on another continent from where these numbers get taken.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  reads: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    if (table === "jobs" || table === "jobs_public") state.reads += 1;
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => (Array.isArray(v) ? v.includes(r[c]) : r[c] === v)));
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
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "anon" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const row = (n: number) => ({
  id: `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`,
  title: `Engineer ${n}`,
  company: `Company ${n}`,
  location: "Chicago, Illinois, United States",
  category: "engineering",
  remote: false,
  remote_scope: "onsite",
  remote_eligibility: null,
  country_code: "US",
  job_type: "full-time",
  verified: true,
  posted_at: new Date(Date.now() - n * 60_000).toISOString(),
  created_at: new Date().toISOString(),
  first_seen_at: new Date().toISOString(),
  salary_min: 150000,
  salary_max: 180000,
  currency: "USD",
  salary_period: "year",
  salary_text: "150k - 180k",
  top_keywords: [],
  company_id: `co_${n}`,
  status: "active",
  is_active: true,
  description: "Build things with React and TypeScript.",
  skills: ["React"],
  apply_url: "",
  companies: { name: `Company ${n}`, logo_url: null },
});

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  state.reads = 0;
  state.tables.jobs = Array.from({ length: 40 }, (_, i) => row(i + 1));
  state.tables.jobs_public = state.tables.jobs;
});

describe("the search route publishes how many queries it issued", () => {
  it("carries dbreads with a count, described as a count and not a duration", async () => {
    const { GET } = await import("../route");
    const res = await GET(new Request(`http://localhost/api/jobs/search?page=1&pageSize=25&country=US&cb=${Math.random()}`) as any);
    const header = res.headers.get("Server-Timing") || "";
    const mark = header.split(",").map((p) => p.trim()).find((p) => p.startsWith("dbreads;"));
    expect(mark, `no dbreads mark in: ${header}`).toBeTruthy();
    // A count is never a duration: dur is 0 and the number rides in the description.
    expect(mark).toContain("dur=0");
    const count = Number((mark as string).match(/reads (\d+)/)?.[1]);
    expect(Number.isInteger(count)).toBe(true);
    expect(count).toBeGreaterThan(0);
    // The count is the route's own number of reads, not a constant: it matches what the fake was asked for.
    expect(count).toBe(state.reads);
  }, 25000);
});

describe("a path that never reached the database carries no count", () => {
  it("omits the description rather than claiming zero reads", async () => {
    // The rule #3118 set for the `db` mark, applied to this one: "reads 0" would be a claim about a request that never
    // asked the database anything. The platform-paused answer returns before any query is built.
    process.env.PLATFORM_JOBS_API_PAUSED = "true";
    try {
      const { GET } = await import("../route");
      const res = await GET(new Request(`http://localhost/api/jobs/search?page=1&pageSize=25&country=US&cb=${Math.random()}`) as any);
      const header = res.headers.get("Server-Timing") || "";
      const mark = header.split(",").map((p) => p.trim()).find((p) => p.startsWith("dbreads;"));
      if (mark) expect(mark).not.toContain("desc=");
      expect(header).not.toContain('reads 0');
    } finally {
      delete process.env.PLATFORM_JOBS_API_PAUSED;
    }
  }, 25000);
});
