// The years bands are on unless the variable says otherwise (25 Dec 2026), and an unstated row is kept below the matches.
//
// Two facts, both measured on production on 25 Dec 2026, are why this file exists. First, EXPERIENCE_BANDS_ENABLED was
// read as `v === "true"` and the variable is set nowhere - not in a wrangler file, not in an env file, not in
// SHIP_ON_FLAGS - so the Experience control rendered, the client sent `yearsBands`, and both routes ignored it: the
// filter looked shipped and changed nothing for a reader. Second, 21 of the newest 25 rows state no years at all, so the
// old predicate ("the row must state years before a band can match it") would have emptied a band pick even once the
// flag was on.
//
// So the cells below pin the pair: a band pick changes the set a plain search returns; a row whose stated years overlap
// the band is served as a match; a row that states no years is KEPT and served BELOW those matches, carrying the
// `experience` rung; a row that states a different band is never served as a match; and an explicit false keeps the old
// path reachable, with the parameter ignored.
//
// These are route cells, not unit cells, because the flag being on is not the property that matters - the route has to
// act on it. A test of `experienceBandsEnabled` alone stays green if the route stops calling it, which is the wiring
// this pins.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, any>,
  reads: [] as Array<{ table: string; cols: string; ins: Array<{ col: string; values: unknown[] }>; limit: number | null }>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const ins: Array<{ col: string; values: unknown[] }> = [];
    let limit: number | null = null;
    const orders: Array<{ col: string; asc: boolean }> = [];
    const record = { table, cols: "", ins, limit: null as number | null };
    const run = () => {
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
      if (limit !== null) data = data.slice(0, limit);
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          record.cols = String((b as any).__cols ?? "");
          record.limit = limit;
          state.reads.push(record);
          return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        }
        if (prop === "select") return (cols: string) => { (b as any).__cols = cols; return b; };
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (ins.push({ col: c, values: v }), preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "gte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "not") return (c: string, op: string, v: string) => (preds.push((r) => !(op === "ilike" && String(r[c] ?? "").toLowerCase().includes(v.replace(/^%|%$/g, "").toLowerCase()))), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((limit = t - f + 1), b);
        if (prop === "limit") return (n: number) => ((limit = n), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => ({ data: { user: state.users[t] ?? null }, error: null }) },
    from,
    rpc: (name: string, args: any) => {
      const runner = () => {
        if (name === "jobs_matching_job_function_filter") {
          const cats: string[] = args?.p_category ?? [];
          const secs: string[] = args?.p_section ?? [];
          const data = (state.tables.jobs || []).filter(
            (r) =>
              (!cats.length || cats.includes(r.job_function_category)) &&
              (!secs.length || secs.includes(r.job_function_section)),
          );
          return Promise.resolve({ data, error: null });
        }
        return Promise.resolve({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null });
      };
      const proxy: any = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") return (res: any, rej: any) => runner().then(res, rej);
          return () => proxy;
        },
      });
      return proxy;
    },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const NOW = Date.now();
const mk = (id: string, o: Record<string, unknown>) => ({
  id, title: "Registered Nurse", company: "Acme", location: "Bengaluru, India", category: "healthcare",
  remote: false, remote_scope: "onsite", remote_eligibility: null, country_code: "IN", job_type: "full-time",
  verified: true, posted_at: new Date(NOW).toISOString(), created_at: new Date(NOW).toISOString(),
  apply_url: "", description: "", skills: [], top_keywords: [], company_id: "co_1", status: "active", is_active: true,
  salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null,
  min_experience_years: null, max_experience_years: null,
  companies: { name: "Acme", logo_url: null }, ...o,
});

// Three rows that state different amounts, and one that states nothing at all.
const JUNIOR = mk("00000000-0000-4000-8000-000000000301", { min_experience_years: 0, max_experience_years: 1 });
const SENIOR = mk("00000000-0000-4000-8000-000000000302", { min_experience_years: 8, max_experience_years: null });
const MID = mk("00000000-0000-4000-8000-000000000303", { min_experience_years: 3, max_experience_years: 5 });
const UNSTATED = mk("00000000-0000-4000-8000-000000000304", { min_experience_years: null, max_experience_years: null });

let search: (r: Request) => Promise<Response>;
const get = (qs: string) =>
  search(new Request(`http://localhost/api/jobs/search?${qs}&eligibility=off`, { headers: { Authorization: "Bearer tok-in" } }));
const ids = (body: any) => (body.jobs || []).map((j: any) => String(j.id)).sort();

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
  delete process.env.EXPERIENCE_BANDS_ENABLED;
  state.reads = [];
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
    jobs: [JUNIOR, SENIOR, MID, UNSTATED],
    jobs_public: [JUNIOR, SENIOR, MID, UNSTATED],
    job_function_pill_map: [],
  };
});

afterAll(() => { delete process.env.EXPERIENCE_BANDS_ENABLED; });

const rows = (body: any) => (body.jobs || []).map((j: any) => ({ id: String(j.id), rungs: j.tierProvenance?.relaxations ?? [] }));
const strictIds = (body: any) => rows(body).filter((r: any) => r.rungs.length === 0).map((r: any) => r.id).sort();

describe("the bands are the default path, with no variable set", () => {
  it("a band pick changes the set a plain search returns", async () => {
    const plain = await (await get("pageSize=25&page=1&search=nurse")).json();
    const banded = await (await get("pageSize=25&page=1&search=nurse&yearsBands=8%2B")).json();
    expect(strictIds(plain)).toEqual([JUNIOR.id, SENIOR.id, MID.id, UNSTATED.id].sort());
    // The band's own answer is the senior nurse; the row that states no years is kept but is NOT a match for the band.
    expect(strictIds(banded)).toEqual([SENIOR.id]);
    expect(strictIds(banded)).not.toEqual(strictIds(plain));
  });

  it("keeps the row that states no years, below the rows that state a matching band", async () => {
    const body = await (await get("pageSize=25&page=1&search=nurse&yearsBands=8%2B")).json();
    const served = rows(body);
    expect(served.map((r: any) => r.id)).toEqual([SENIOR.id, UNSTATED.id]);
    expect(served[0].rungs).toEqual([]);
    expect(served[1].rungs).toEqual(["experience"]);
  });

  it("a band returns only the rows whose stated range overlaps it, as matches", async () => {
    const mid = await (await get("pageSize=25&page=1&yearsBands=3-5")).json();
    expect(strictIds(mid)).toEqual([MID.id]);
    const junior = await (await get("pageSize=25&page=1&yearsBands=0-1")).json();
    expect(strictIds(junior)).toEqual([JUNIOR.id]);
  });

  it("a row that states no years is never served as a match for a band", async () => {
    const body = await (await get("pageSize=25&page=1&yearsBands=0-1,1-3,3-5,5-8,8%2B")).json();
    expect(strictIds(body)).toEqual([JUNIOR.id, SENIOR.id, MID.id].sort());
    const unstated = rows(body).find((r: any) => r.id === UNSTATED.id);
    expect(unstated, "the unstated row is kept, not hidden").toBeTruthy();
    expect(unstated!.rungs).toEqual(["experience"]);
  });

  it("an explicit false keeps the old path reachable, and the param is ignored", async () => {
    process.env.EXPERIENCE_BANDS_ENABLED = "false";
    const banded = await (await get("pageSize=25&page=1&yearsBands=8%2B")).json();
    expect(rows(banded).map((r: any) => r.id).sort()).toEqual([JUNIOR.id, SENIOR.id, MID.id, UNSTATED.id].sort());
    expect(rows(banded).every((r: any) => r.rungs.length === 0)).toBe(true);
  });
});
