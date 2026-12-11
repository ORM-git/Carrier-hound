// Owner rule (11 Dec): an explicit filter the user set replaces the corresponding profile-derived inference instead of
// intersecting with it. /api/jobs/recommended applies the profile's role/skill relevance prefilter to the pool, so a
// category chip must turn that prefilter off (otherwise "category=legal" AND "title matches engineer" returns nothing)
// while a request with no explicit filter keeps it, or the default feed loses its personalization.
// Only Supabase is faked.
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


const day = (n: number) => new Date(Date.UTC(2026, 11, 10 - n)).toISOString();
const job = (i: number, o: Record<string, unknown>) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  company: `Company ${i}`, companies: { name: `Company ${i}`, logo_url: null }, company_id: `co_${i}`,
  category: "engineering", country_code: "US", verified: true, posted_at: day(i), created_at: day(i),
  salary_min: 100000, salary_max: 150000, currency: "USD", salary_period: "year", salary_text: "$100k - $150k",
  apply_url: `https://careers.example.com/apply/${i}`, description: "Builds engineer tooling", skills: ["TypeScript"],
  status: "active", is_active: true, job_type: "full-time", remote: true, location: "Remote", remote_scope: "worldwide", ...o,
});
// Two rows the profile's role terms would never match, and two it would.
const JOBS = [
  job(1, { title: "Paralegal", category: "legal" }),
  job(2, { title: "Compliance Officer", category: "legal" }),
  job(3, { title: "Senior Engineer", category: "engineering" }),
  job(4, { title: "Platform Developer", category: "engineering" }),
];

let recommended: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  recommended = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

beforeEach(() => {
  state.users = {};
  state.tables = { jobs: JOBS.map((j) => ({ ...j })), jobs_public: JOBS.map((j) => ({ ...j })), subscriptions: [] };
});

const get = async (qs: string) => {
  const res = await recommended(new Request(`http://localhost/api/jobs/recommended?${qs}`));
  expect(res.status).toBe(200);
  return res.json();
};
const titles = (body: any) => (body.jobs || []).map((j: any) => j.title).sort();
const order = (body: any) => (body.jobs || []).map((j: any) => j.title);

describe("an explicit category replaces the profile's role inference, it does not intersect with it", () => {
  it("category=legal with profile roles present returns the legal rows, not an empty list", async () => {
    const body = await get("category=legal&roles=Software%20Engineer&pageSize=20");
    expect(titles(body)).toEqual(["Compliance Officer", "Paralegal"]);
  });

  it("with no category set the profile's role inference still applies: matched rows lead, the corpus follows", async () => {
    const body = await get("roles=Software%20Engineer&pageSize=20");
    // The profile's role terms still shape the feed when the user set no filter: the two rows it matches lead, and the
    // rows that only enter as the corpus continuation (relevance gate relaxed) follow them.
    expect(order(body).slice(0, 2)).toEqual(["Senior Engineer", "Platform Developer"]);
    expect(titles(body)).toHaveLength(4);
  });
});
