// The saved country and job type used to be resolved inside the client pool alone, so on a category page the
// title-list queries that actually run asked for nothing: the filter bar rendered "Country (saved): IN" while
// the request went out global. This asserts the rule at the level that matters - every feed query a signed-in
// request builds carries the resolved country and job type - so a builder added later cannot quietly skip it.
import { describe, expect, it, vi } from "vitest";

type Call = { query: number; m: string; a: any[] };

const calls: Call[] = [];
let queryNo = 0;

const row = {
  id: "in-1", title: "Product Manager", company: "Fixture", location: "Remote", remote: true,
  remote_scope: "worldwide", remote_eligibility: "worldwide", job_type: "full-time",
  country: "India", country_code: "IN", category: "product",
  posted_at: "2026-12-10T00:00:00Z", created_at: "2026-12-10T00:00:00Z", first_seen_at: "2026-12-10T00:00:00Z",
  is_active: true, status: "active", source_type: null, salary_min: null, salary_max: null,
};

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const b: any = {};
    for (const m of ["select", "eq", "in", "is", "not", "ilike", "or", "order", "range", "limit"]) {
      b[m] = (...a: any[]) => { calls.push({ query: queryNo, m, a }); return b; };
    }
    b.then = (res: any, rej: any) => Promise.resolve({ data: [row], error: null, count: null }).then(res, rej);
    return {
      from: (t: string) => { queryNo++; calls.push({ query: queryNo, m: "from", a: [t] }); return b; },
      auth: { getSession: async () => ({ data: { session: null } }) },
    };
  },
}));

const run = async () => {
  calls.length = 0;
  queryNo = 0;
  const { getLiveJobs } = await import("@/lib/jobs/service");
  const candidate = { confirmedAt: "2026-12-01T00:00:00Z", name: "X", skills: ["product"], jobTitles: ["product manager"] } as any;
  const preferences = { countryCode: "IN", employmentTypes: ["full-time"], roles: ["product manager"], experienceLevel: "senior" } as any;
  await getLiveJobs({ sortBy: "match", candidate, preferences, category: "product", pageSize: 25 } as any);
  const groups = new Map<number, Call[]>();
  for (const c of calls) {
    if (!groups.has(c.query)) groups.set(c.query, []);
    groups.get(c.query)!.push(c);
  }
  // Only the feed builders: the ones that filter on is_active and status.
  return Array.from(groups.values()).filter((g) =>
    g.some((c) => c.m === "eq" && c.a[0] === "is_active") && g.some((c) => c.m === "eq" && c.a[0] === "status")
  );
};

describe("every feed query a signed-in request builds", () => {
  it("asks for the reader's saved country and job type", async () => {
    const feedQueries = await run();
    expect(feedQueries.length).toBeGreaterThan(0);
    for (const [i, g] of feedQueries.entries()) {
      const clauses = g.filter((c) => c.m === "or" || c.m === "eq").map((c) => JSON.stringify(c.a)).join(" ");
      expect(clauses, `feed query ${i + 1} must carry the country`).toContain("country_code");
      expect(clauses, `feed query ${i + 1} must carry the job type`).toContain("job_type");
    }
  });

  it("an explicit country on screen still wins over the saved one", async () => {
    calls.length = 0;
    queryNo = 0;
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const candidate = { confirmedAt: "2026-12-01T00:00:00Z", name: "X", skills: ["product"], jobTitles: ["product manager"] } as any;
    const preferences = { countryCode: "IN", employmentTypes: ["full-time"], roles: ["product manager"] } as any;
    await getLiveJobs({ sortBy: "match", candidate, preferences, category: "product", countryCode: "US", pageSize: 25 } as any);
    const groups = new Map<number, Call[]>();
    for (const c of calls) {
      if (!groups.has(c.query)) groups.set(c.query, []);
      groups.get(c.query)!.push(c);
    }
    const feedQueries = Array.from(groups.values()).filter((g) => g.some((c) => c.m === "eq" && c.a[0] === "is_active"));
    for (const g of feedQueries) {
      const clauses = g.filter((c) => c.m === "or" || c.m === "eq").map((c) => JSON.stringify(c.a)).join(" ");
      expect(clauses).toContain("US");
      expect(clauses).not.toContain("IN");
    }
  });
});
