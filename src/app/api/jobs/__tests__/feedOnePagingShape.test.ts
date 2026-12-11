// One paging shape on both feed routes: no list read asks Postgres for a total, so totalCount is always null, rows and
// hasNextPage come from the page itself, and /api/jobs/search pages by cursor (page > 1 without one is a 400, never a
// silent offset read). Covers the keyword and plain-filter search paths and the recommended ranked pool and
// explicit-filter DB-paging path. Only Supabase is faked.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>, tables: {} as Record<string, any[]> }));

vi.mock("@supabase/supabase-js", async () => {
  const { matchesPostgrestOr: orMatch } = await import("@/lib/jobs/__tests__/postgrestLogicTree");
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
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
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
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

const day = (n: number) => new Date(Date.UTC(2026, 10, 18 - n)).toISOString();
const job = (i: number, o: Record<string, unknown>) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  company: `Company ${i}`, companies: { name: `Company ${i}`, logo_url: null }, company_id: `co_${i}`,
  category: "engineering", country_code: "US", verified: true, posted_at: day(i), created_at: day(i),
  salary_min: 100000, salary_max: 150000, currency: "USD", salary_period: "year", salary_text: "$100k - $150k",
  apply_url: `https://careers.example.com/apply/${i}`, description: "Builds engineer tooling", skills: ["TypeScript"],
  status: "active", is_active: true, job_type: "full-time", remote: true, location: "Remote", remote_scope: "worldwide", ...o,
});
const JOBS = [
  job(1, { title: "Senior Engineer" }),
  job(2, { title: "Engineer, Platform" }),
  job(3, { title: "Engineer, Data" }),
  job(4, { title: "Engineer, Frontend", job_type: "contract" }),
  job(5, { title: "Engineer, Mobile", job_type: "contract" }),
  job(6, { title: "Designer", category: "design", job_type: "contract" }),
  job(7, { title: "Engineer, QA", job_type: "part-time" }),
  job(8, { title: "Recruiter", category: "hr", job_type: "part-time" }),
];

let search: (r: Request) => Promise<Response>;
let recommended: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
  recommended = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

beforeEach(() => {
  state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
  state.tables = { jobs: JOBS.map((j) => ({ ...j })), jobs_public: JOBS.map((j) => ({ ...j })), subscriptions: [] };
});

const get = async (route: (r: Request) => Promise<Response>, url: string, token?: string) => {
  const res = await route(new Request(url, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined));
  expect(res.status).toBe(200);
  return res.json();
};
const rows = (body: any) => (body.jobs || []).map((j: any) => j.id);

// Each case: name, route, request, and the page size the request asks for.
const CASES: Array<[string, "search" | "recommended", string, number]> = [
  ["search keyword", "search", "http://localhost/api/jobs/search?q=engineer&pageSize=3&page=1", 3],
  ["search filter", "search", "http://localhost/api/jobs/search?category=engineering&pageSize=3&page=1", 3],
  ["recommended pool", "recommended", "http://localhost/api/jobs/recommended?pageSize=3&page=1", 3],
  ["recommended db-paging filter", "recommended", "http://localhost/api/jobs/recommended?jobType=full-time&pageSize=2&page=1", 2],
];

describe("every list read answers one page and no count", () => {
  for (const [name, which, url, pageSize] of CASES) {
    it(name, async () => {
      const route = which === "search" ? search : recommended;
      const body = await get(route, url, which === "recommended" ? "tok-free" : undefined);

      // The fixture must return rows, or the shape proves nothing.
      expect(rows(body).length).toBeGreaterThan(0);
      expect(rows(body).length).toBeLessThanOrEqual(pageSize);
      expect(body.totalCount).toBeNull();
      // The ranked pool path only sets it when it can answer exactly; the db-paging path always does.
      expect(body.hasNextPage === undefined || typeof body.hasNextPage === "boolean").toBe(true);
    });
  }
});

describe("/api/jobs/search pages by cursor, never by offset", () => {
  it("page 2 without a cursor is a 400 that asks for one, with no rows and no count", async () => {
    const res = await search(new Request("http://localhost/api/jobs/search?q=engineer&pageSize=3&page=2"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("cursor required for page > 1");
    expect(body.jobs).toEqual([]);
    expect(body.totalCount).toBeNull();
  });

  it("page 2 with the cursor from page 1 returns the next rows, disjoint from page 1", async () => {
    const first = await get(search, "http://localhost/api/jobs/search?q=engineer&pageSize=3&page=1");
    expect(rows(first)).toHaveLength(3);
    expect(first.hasNextPage).toBe(true);
    expect(typeof first.nextCursor).toBe("string");

    const second = await get(search, `http://localhost/api/jobs/search?q=engineer&pageSize=3&page=1&cursor=${encodeURIComponent(first.nextCursor)}`);
    expect(rows(second).length).toBeGreaterThan(0);
    expect(rows(second).filter((id: string) => rows(first).includes(id))).toEqual([]);
    expect(second.totalCount).toBeNull();
  });
});

describe("/api/jobs/recommended keeps offset paging on the pool path", () => {
  it("page 2 returns a different page and still no count", async () => {
    const first = await get(recommended, "http://localhost/api/jobs/recommended?pageSize=3&page=1", "tok-free");
    const second = await get(recommended, "http://localhost/api/jobs/recommended?pageSize=3&page=2", "tok-free");
    expect(rows(second).length).toBeGreaterThan(0);
    expect(rows(second).filter((id: string) => rows(first).includes(id))).toEqual([]);
    expect(second.totalCount).toBeNull();
  });
});
