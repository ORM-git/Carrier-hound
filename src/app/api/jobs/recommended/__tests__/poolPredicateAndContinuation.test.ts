// Two things the feed's pool read must never lose:
//  - the `is_active = true` predicate next to `status = 'active'`. status alone cannot use the active/posted index, so
//    the planner seq-scans and sorts (measured on production with EXPLAIN); and a row that says status='active' while
//    is_active is false must not be served, because the two columns agreeing today is a coincidence, not a contract.
//  - a pool of matches smaller than one page still fills the page from the corpus below it, instead of ending the feed
//    after the last match.
// Only Supabase is faked.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>, tables: {} as Record<string, any[]> }));

vi.mock("@supabase/supabase-js", async () => {
  const { matchesPostgrestOr: orMatch } = await import("@/lib/jobs/__tests__/postgrestLogicTree");
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const eqs: string[] = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    const run = () => {
      let data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      data = [...data].sort((a, b) => {
        for (const o of orders) {
          if (a[o.col] === b[o.col]) continue;
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      const count = data.length;
      if (range) data = data.slice(range[0], range[1] + 1);
      else if (limit !== null) data = data.slice(0, limit);
      return { data, count, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (((state as any).eqs = [...((state as any).eqs || []), c]), preds.push((r) => r[c] === v), b);
        if (prop === "neq") return (c: string, v: unknown) => (preds.push((r) => r[c] !== v), b);
        if (prop === "in") return (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), b);
        if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => orMatch(`${c}.ilike.${p}`, r)), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => orMatch(expr, r)), b);
        if (prop === "not") return (c: string, op: string, v: any) => (preds.push((r) => orMatch(`${c}.not.${op}.${v}`, r)), b);
        if (prop === "is") return (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "limit") return (n: number) => ((limit = n), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b; // select, textSearch, etc.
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
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));



const day = (n: number) => new Date(Date.UTC(2026, 11, 10 - n)).toISOString();
const job = (i: number, o: Record<string, unknown>) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  company: `Company ${i}`, companies: { name: `Company ${i}`, logo_url: null }, company_id: `co_${i}`,
  category: "engineering", country_code: "US", verified: true, posted_at: day(i), created_at: day(i),
  salary_min: 100000, salary_max: 150000, currency: "USD", salary_period: "year", salary_text: "$100k - $150k",
  apply_url: `https://careers.example.com/apply/${i}`, description: "Builds engineer tooling", skills: ["TypeScript"],
  status: "active", is_active: true, job_type: "full-time", remote: true, location: "Remote", remote_scope: "worldwide", ...o,
});

let recommended: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  recommended = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

const get = async (qs: string) => {
  const res = await recommended(new Request(`http://localhost/api/jobs/recommended?${qs}`));
  expect(res.status).toBe(200);
  return res.json();
};
const titles = (body: any) => (body.jobs || []).map((j: any) => j.title);

beforeEach(() => {
  state.users = { "tok-pro": { id: "aaaaaaaa-0000-4000-8000-000000000001", email: "pro@example.com", user_metadata: {} } };
  (state as any).eqs = [];
});

describe("the pool read filters is_active, not only status", () => {
  it("every jobs read carries is_active and an active row is served", async () => {
    state.tables = {
      jobs: [job(1, { title: "Senior Engineer" }), job(2, { title: "Platform Developer" })],
      jobs_public: [], subscriptions: [], user_preferences: [],
    };
    const body = await get("pageSize=20&roles=Software%20Engineer");
    expect(titles(body).sort()).toEqual(["Platform Developer", "Senior Engineer"]);
    const eqs = (state as any).eqs as string[];
    expect(eqs).toContain("is_active");
    expect(eqs).toContain("status");
  });

  it("a row that says status=active but is_active=false is not served, and neither is an expired one", async () => {
    state.tables = {
      jobs: [
        job(1, { title: "Senior Engineer" }),
        job(2, { title: "Platform Developer", is_active: false }), // status still says active
        job(3, { title: "Backend Engineer", status: "expired", is_active: false }),
      ],
      jobs_public: [], subscriptions: [], user_preferences: [],
    };
    const body = await get("pageSize=20&roles=Software%20Engineer");
    expect(titles(body)).toEqual(["Senior Engineer"]);
  });
});

describe("a pool of matches smaller than a page still fills the page from the corpus", () => {
  it("one match plus five corpus rows gives a full page, match first", async () => {
    state.tables = {
      jobs: [
        job(1, { title: "Senior Engineer" }),
        job(2, { title: "Paralegal", category: "legal" }),
        job(3, { title: "Compliance Officer", category: "legal" }),
        job(4, { title: "Registered Nurse", category: "healthcare" }),
        job(5, { title: "Sales Executive", category: "sales" }),
        job(6, { title: "Product Designer", category: "design" }),
      ],
      jobs_public: [], subscriptions: [], user_preferences: [],
    };
    const body = await get("pageSize=4&roles=Software%20Engineer");
    expect(titles(body)).toHaveLength(4);
    expect(titles(body)[0]).toBe("Senior Engineer");
  });
});
