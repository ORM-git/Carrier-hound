// Shared offline harness for /api/jobs/recommended edge fixtures and the flip rehearsal. Same in-memory Supabase and
// Redis fakes as #1006's flagMatrix.test.ts, plus .not/.gt/.gte/.lt/.lte (no-ops there), so the salary and seniority
// hard gates are really evaluated. Use from a test file:
//   vi.mock("@supabase/supabase-js", async () => (await import("./fixtures/routeHarness")).supabaseModule());
//   vi.mock("@/lib/cache/redis", async () => (await import("./fixtures/routeHarness")).redisModule());
//   vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
// No network, credential, real database or real flag.
import { evalPostgrestNode, matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { MATRIX_JOBS, MATRIX_NOW, MATRIX_PREFS } from "./flagMatrixFixtures";

export const state = {
  tables: {} as Record<string, any[]>,
  jobQueries: [] as string[],
  redis: new Map<string, string>(),
  redisCalls: [] as string[],
  redisInits: 0,
};

export function supabaseModule() {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let kind = "pool";
    const node = (col: string, op: string, v: unknown) => (r: any) => evalPostgrestNode(`${col}.${op}.${v === null ? "null" : String(v)}`, r);
    const run = () => {
      if (table.startsWith("jobs")) state.jobQueries.push(kind);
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
      return { data, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => ((kind = c === "id" ? "by-id" : kind), preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        // SQL semantics: a NULL comparison excludes the row, and NOT(NULL) is still NULL.
        if (prop === "not") return (c: string, op: string, v: unknown) => (preds.push((r) => node(c, op, v)(r) === false), b);
        if (prop === "gt" || prop === "gte" || prop === "lt" || prop === "lte") return (c: string, v: unknown) => (preds.push((r) => node(c, prop, v)(r) === true), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const users: Record<string, string> = { "tok-u1": "u1", "tok-u2": "u2" };
  const client = {
    auth: { getUser: async (t: string) => (users[t] ? { data: { user: { id: users[t], email: `${users[t]}@example.com`, user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
}

export function redisModule() {
  return {
    getRedis: () => (state.redisInits++, {
      get: async (k: string) => (state.redisCalls.push(`get ${k}`), state.redis.get(k) ?? null),
      set: async (k: string, v: string) => (state.redisCalls.push(`set ${k}`), state.redis.set(k, v), true),
      del: async () => true, incr: async () => null, isEnabled: () => true,
    }),
  };
}

export type Flags = { T: boolean; C: boolean; P: boolean };
export const STATES: Flags[] = [false, true].flatMap((T) => [false, true].flatMap((C) => [false, true].map((P) => ({ T, C, P }))));
export const label = (f: Flags) => `T${+f.T}C${+f.C}P${+f.P}`;
export const ENV = ["TIER_CONTINUATION_ENABLED", "SHARED_RANKING_CACHE_ENABLED", "RANKING_POOL_VERSION"];
/** Same end-of-results detector as flagMatrix.test.ts (row 49). */
export const END = /end.?of.?results|no more (results|jobs)|endMessage|end_message|isEnd|reachedEnd|exhausted|broadened/i;

export function applyFlags(f: Flags, poolVersion = "wave-42") {
  for (const k of ENV) delete process.env[k];
  if (f.T) process.env.TIER_CONTINUATION_ENABLED = "true";
  if (f.C) process.env.SHARED_RANKING_CACHE_ENABLED = "true";
  if (f.P) process.env.RANKING_POOL_VERSION = poolVersion;
}

/** Set a raw RANKING_POOL_VERSION value (undefined = unset), for gate-boundary fixtures. */
export function setPoolVersion(v: string | undefined) {
  if (v === undefined) delete process.env.RANKING_POOL_VERSION;
  else process.env.RANKING_POOL_VERSION = v;
}

export function setTables(jobs: any[] = MATRIX_JOBS, prefs: any[] = MATRIX_PREFS) {
  state.tables = { jobs, jobs_public: jobs, subscriptions: [], user_preferences: prefs };
}

/** Fresh store and counters for a fixture run; flags applied; default MATRIX tables. */
export function reset(f: Flags) {
  applyFlags(f);
  setTables();
  state.redis = new Map();
  state.redisCalls = [];
  state.redisInits = 0;
  state.jobQueries = [];
}

export function setupEnv() {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
}
export { MATRIX_NOW };

export type Get = (r: Request) => Promise<Response>;
/** One request; returns the body plus the job-query kinds and Redis calls it caused. */
export async function call(GET: Get, qs: string, token: string | null) {
  state.jobQueries = [];
  const before = state.redisCalls.length;
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?${qs}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json(), queries: [...state.jobQueries], redis: state.redisCalls.slice(before) };
}
