// The guest branch reads jobs_public, and the view's own predicate is `is_active = true OR status = 'active'`. A
// disjunction cannot use the partial index on is_active, so the guest read seq-scanned and sorted every matching row.
// The route now sends `is_active = true` as an explicit conjunct on both branches, which both makes the index usable
// and stops the view serving a row that says status='active' while is_active is false.
// Only Supabase is faked.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ users: {} as Record<string, any>, tables: {} as Record<string, any[]>, eqs: [] as string[] }));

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
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        if (prop === "eq") return (c: string, v: unknown) => (state.eqs.push(c), preds.push((r) => r[c] === v), b);
        if (prop === "neq") return (c: string, v: unknown) => (preds.push((r) => r[c] !== v), b);
        if (prop === "in") return (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), b);
        if (prop === "is") return (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), b);
        if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => orMatch(`${c}.ilike.${p}`, r)), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => orMatch(expr, r)), b);
        if (prop === "not") return (c: string, op: string, v: any) => (preds.push((r) => orMatch(`${c}.not.${op}.${v}`, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "limit") return (n: number) => ((limit = n), b);
        return () => b;
      },
    });
    return b;
  }
  const client = {
    from,
    rpc: async () => ({ data: null, error: { message: "no rpc in this fake" } }),
    auth: {
      getUser: async (token?: string) => ({ data: { user: state.users[token || ""] ?? null }, error: state.users[token || ""] ? null : { message: "no session" } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));


const day = (n: number) => new Date(Date.UTC(2026, 11, 10 - n)).toISOString();
const job = (i: number, o: Record<string, unknown>) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  title: `Engineer ${i}`, company: "Verified Employer", company_id: null,
  category: "engineering", country_code: "US", verified: true, posted_at: day(i), created_at: day(i),
  salary_text: null, description: null, apply_url: null, skills: [],
  status: "active", is_active: true, job_type: "full-time", remote: true, location: "Remote", remote_scope: "worldwide",
  first_seen_at: day(i), last_seen_at: day(i), ...o,
});

let recommended: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  delete process.env.SUPABASE_SERVICE_ROLE_KEY; // the guest branch: no service key, no bearer token
  // The admin client cannot be built from env without the service key; hand the route the same fake.
  const { createClient } = await import("@supabase/supabase-js");
  (globalThis as any).__mockSupabaseClient = (createClient as any)("https://fake.supabase.co", "service-role-fake");
  recommended = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

beforeEach(() => {
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  state.users = {};
  state.eqs = [];
});

const get = async (qs: string) => {
  const res = await recommended(new Request(`http://localhost/api/jobs/recommended?${qs}`));
  expect(res.status).toBe(200);
  return res.json();
};
const titles = (body: any) => (body.jobs || []).map((j: any) => j.title);

describe("the guest read filters is_active as well as status", () => {
  it("a normal active row is still served", async () => {
    state.tables = { jobs_public: [job(1)], jobs: [], subscriptions: [], user_preferences: [] };
    const body = await get("pageSize=20");
    expect(titles(body)).toEqual(["Engineer 1"]);
  });

  it("a row with status=active and is_active=false is not served", async () => {
    state.tables = { jobs_public: [job(1), job(2, { is_active: false })], jobs: [], subscriptions: [], user_preferences: [] };
    const body = await get("pageSize=20");
    expect(titles(body)).toEqual(["Engineer 1"]);
  });

  it("every guest jobs_public read carries is_active", async () => {
    state.tables = { jobs_public: [job(1)], jobs: [], subscriptions: [], user_preferences: [] };
    await get("pageSize=20");
    expect(state.eqs).toContain("is_active");
  });
});
