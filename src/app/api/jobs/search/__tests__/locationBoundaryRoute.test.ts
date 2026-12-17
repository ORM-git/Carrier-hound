// The location authority on /api/jobs/search (owner, 14 Dec; the defect reported on 17 Dec).
//
// The clause this route puts on the pool is `location.ilike.%pattern%`. The San Francisco entry carries the alias
// "sf", so the clause returns "Mansfield" as well, and this route had no row predicate outside the deadline fallback:
// the substring was the answer. This file pins the two things a reader can see - the rows, and the total the page
// claims beside them.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, users: {} as Record<string, any>, queries: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    const run = () => {
      if (table.startsWith("jobs")) state.queries += 1;
      let data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      data.sort((a, b) => {
        for (const o of orders) {
          if (a[o.col] === b[o.col]) continue;
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      if (range) data = data.slice(range[0], range[1] + 1);
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "gte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "not") return (c: string, op: string, v: string) => (preds.push((r) => !(op === "ilike" && String(r[c] ?? "").toLowerCase().includes(v.replace(/^%|%$/g, "").toLowerCase()))), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "limit") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => ({ data: { user: state.users[t] ?? null }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const NOW = Date.now();
const mk = (id: string, o: Record<string, unknown>) => ({
  id, title: "Backend Engineer", company: "Acme", location: "Bengaluru, India", category: "engineering",
  remote: false, remote_scope: "onsite", remote_eligibility: null, country_code: "US", job_type: "full-time",
  verified: true, posted_at: new Date(NOW).toISOString(), created_at: new Date(NOW).toISOString(),
  apply_url: "", description: "", skills: [], top_keywords: [], company_id: "co_1", status: "active", is_active: true,
  salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null,
  companies: { name: "Acme", logo_url: null }, ...o,
});

// The row the filter really names: "sf" appears at a boundary, so it survives.
const SF_ROW = mk("00000000-0000-4000-8000-0000000000a1", { location: "SF, CA, United States", title: "Frontend Developer" });
// The live defect: "sf" appears inside "Mansfield", so the clause returns it and the predicate must not.
const MANSFIELD = mk("00000000-0000-4000-8000-0000000000a2", {
  location: "Mansfield, MA, United States", title: "Sales Advisor", category: "sales",
});

let search: (r: Request) => Promise<Response>;
const get = (qs: string) =>
  search(new Request(`http://localhost/api/jobs/search?${qs}&eligibility=off`, { headers: { Authorization: "Bearer tok-in" } }));

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

afterEach(() => {
  delete process.env.TIER_CONTINUATION_ENABLED;
});

beforeEach(() => {
  // The ladder is off here: this file is about the row predicate, and a rung that opens the place would put rows on
  // the page for a different reason.
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.queries = 0;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
    jobs: [SF_ROW, MANSFIELD],
    jobs_public: [SF_ROW, MANSFIELD],
  };
});

describe("a location filter decides rows at a token boundary, and does not claim the substring's count", () => {
  it("serves the row the filter names and drops the one it only contains", async () => {
    const res = await get("location=sf&page=1&pageSize=10&sortBy=newest");
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = (body.jobs || []).map((j: any) => j.id);
    expect(ids).toContain(SF_ROW.id);
    expect(ids, "Mansfield is not a San Francisco row").not.toContain(MANSFIELD.id);
  });

  it("does not present the clause's count as the matched total", async () => {
    // The count is the DB's answer to the clause, so it counts Mansfield too. Presenting it as "matched" would put
    // two jobs over a page of one - the same treatment the country filter gets, for the same reason.
    const body = await (await get("location=sf&page=1&pageSize=10&sortBy=newest")).json();
    expect(body.totalCountScope).toBe("unfiltered_estimate");
  });
});
