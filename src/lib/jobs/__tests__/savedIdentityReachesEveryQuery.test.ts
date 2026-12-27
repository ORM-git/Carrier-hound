// The filter bar says "Country (saved): IN" and "Full-time" while the request a category page builds asked for
// nothing, so the feed came back global. Saved preferences are a hard filter on the browse path and a ranking
// input on the recommended path (route.test.ts:1409), so this asserts the rule where it belongs: every query a
// category browse builds carries the resolved country and job type, and a browse with an explicit chip still
// wins over the saved row.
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

// The feed builders are the queries that filter on is_active and status. A category browse sorts by newest and
// carries no resume, which is the page whose chips lie today.
const feedQueries = () => {
  const groups = new Map<number, Call[]>();
  for (const c of calls) {
    if (!groups.has(c.query)) groups.set(c.query, []);
    groups.get(c.query)!.push(c);
  }
  return Array.from(groups.values()).filter((g) =>
    g.some((c) => c.m === "eq" && c.a[0] === "is_active") && g.some((c) => c.m === "eq" && c.a[0] === "status")
  );
};

const clausesOf = (g: Call[]) =>
  g.filter((c) => c.m === "or" || c.m === "eq").map((c) => JSON.stringify(c.a)).join(" ");

const browse = async (extra: Record<string, unknown>) => {
  calls.length = 0;
  queryNo = 0;
  const { getLiveJobs } = await import("@/lib/jobs/service");
  const preferences = {
    countryCode: "IN", employmentTypes: ["full-time"], roles: ["product manager"], experienceLevel: "senior",
  } as any;
  await getLiveJobs({ sortBy: "newest", preferences, category: "product", pageSize: 25, ...extra } as any);
  return feedQueries();
};

describe("every feed query a category browse builds", () => {
  it("asks for the reader's saved country and job type", async () => {
    const queries = await browse({});
    expect(queries.length).toBeGreaterThan(0);
    for (const [i, g] of queries.entries()) {
      const clauses = clausesOf(g);
      expect(clauses, `browse query ${i + 1} must carry the saved country`).toContain("country_code");
      expect(clauses, `browse query ${i + 1} must carry the saved job type`).toContain("job_type");
    }
  });

  it("an explicit country on screen still wins over the saved one", async () => {
    const queries = await browse({ countryCode: "US" });
    expect(queries.length).toBeGreaterThan(0);
    for (const g of queries) {
      const clauses = clausesOf(g);
      expect(clauses).toContain("US");
      expect(clauses).not.toContain(".IN");
    }
  });
});
