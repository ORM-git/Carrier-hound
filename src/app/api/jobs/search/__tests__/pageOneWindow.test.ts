import { decodeCursor } from "@/lib/pagination/cursor";
import { PAGE_ONE_WINDOW_DAYS, pageOneWindowFloor } from "@/lib/jobs/pageOneWindow";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Page-1 window (pageOneWindow.ts; operator decision taken to fix the page-1 timeout): page 1 of a filtered search is served from jobs posted
// inside PAGE_ONE_WINDOW_DAYS, in date order, and the cursor continues by date below it. Deeper pages are unchanged.
// (harness copied from guestTimeoutFallback.test.ts)

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  selects: [] as Array<{ table: string; cols: string }>,
  queries: [] as Array<{ table: string; orders: string[]; limit: number | null; hasCursor: boolean; gte: Array<[string, unknown]> }>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    // Keyset predicate from .or(): enough of it to page for real, so a walk test cannot pass on a mock that ignores it.
    let keyset: { lt: string | null; eq: string | null; idLt: string | null } | null = null;
    const q = { table, orders: [] as string[], limit: null as number | null, hasCursor: false, gte: [] as Array<[string, unknown]> };
    let recorded = false;
    const run = () => {
      if (table.startsWith("jobs") && !recorded) { recorded = true; state.queries.push(q); }
      const data = (state.tables[table] || []).filter((r) => {
        if (!filters.every(([c, v]) => (c === "posted_at" ? Boolean(r.posted_at) && String(r.posted_at) >= String(v) : r[c] === v))) return false;
        if (!keyset) return true;
        const at = r.posted_at ? String(r.posted_at) : null;
        if (at === null) return false;
        if (keyset.lt && at < keyset.lt) return true;
        if (keyset.eq && at === keyset.eq && keyset.idLt) return String(r.id) < keyset.idLt;
        return false;
      });
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => (state.selects.push({ table, cols: String(cols) }), b);
        if (prop === "order") return (c: string) => (q.orders.push(c), b);
        if (prop === "limit") return (n: number) => ((q.limit = n), b);
        if (prop === "or")
          return (f: string) => {
            if (/posted_at\.lt/.test(f)) {
              q.hasCursor = true;
              const lt = /posted_at\.lt\.([^,)]+)/.exec(f)?.[1] ?? null;
              const eq = /posted_at\.eq\.([^,)]+)/.exec(f)?.[1] ?? null;
              const idLt = /id\.lt\.([0-9a-fA-F-]{36})/.exec(f)?.[1] ?? null;
              keyset = { lt, eq, idLt };
            }
            return b;
          };
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "gte") return (c: string, v: unknown) => (filters.push([c, v]), q.gte.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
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
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const mk = (n: number, verified: boolean, daysAgo: number) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`,
  title: `Role ${n}`, company: `Acme ${n}`, location: "Remote", category: "logistics",
  remote: true, remote_scope: "worldwide", country_code: "IN", job_type: "full-time", verified,
  posted_at: new Date(Date.now() - daysAgo * 86_400_000 - n * 3600e3).toISOString(),
  created_at: new Date().toISOString(), top_keywords: [], company_id: `co_${n}`, status: "active", is_active: true,
});

const req = (url: string) => new Request(url);
let search: (r: Request) => Promise<Response>;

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
  state.selects = [];
  state.users = {};
  state.queries = [];
});

const get = (qs: string) => search(req(`http://localhost/api/jobs/search?${qs}`));
const FILTERED = "countryCode=IN&category=logistics&sortBy=match&pageSize=4";

describe("filtered page 1: bounded recent window in date order", () => {
  it("serves page 1 from the window with a posted_at floor and no verified-first order", async () => {
    state.tables = { jobs: Array.from({ length: 12 }, (_, i) => mk(i + 1, i % 2 === 0, 1)) };
    const before = Date.now();
    const res = await get(FILTERED);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.jobs).toHaveLength(4);

    // The page query carries the window floor and runs in date order (no verified key in the order or the cursor).
    const pageQuery = state.queries[0];
    expect(pageQuery.gte).toHaveLength(1);
    const floor = String(pageQuery.gte[0][1]);
    expect(pageQuery.gte[0][0]).toBe("posted_at");
    expect(Math.abs(Date.parse(floor) - (before - PAGE_ONE_WINDOW_DAYS * 86_400_000))).toBeLessThan(60_000);
    expect(pageQuery.orders).toEqual(["posted_at", "id"]);
    const cur: any = decodeCursor(String(body.nextCursor));
    expect(cur.verified).toBeUndefined();
    // The window is a page, not the whole result set: paging continues below it.
    expect(body.hasNextPage).toBe(true);
  });

  it("reports the windowed total as an estimate and spends no extra query on it", async () => {
    state.tables = { jobs: Array.from({ length: 12 }, (_, i) => mk(i + 1, true, 1)) };
    const res = await get(FILTERED);
    const body: any = await res.json();
    // The window counts only itself, so the number is a lower bound: flagged as an estimate, never presented as exact.
    expect(body.totalCountScope).toBe("unfiltered_estimate");
    // Page 1 issues exactly the queries it issued before the window: no second round trip for a full-set count.
    expect(state.queries).toHaveLength(1);
    expect(body.totalCount).toBe(12);
  });

  it("the cursor keeps the walk in date order below the window: no floor, no verified key", async () => {
    // Page 1 is date ordered, so the pages after it must be too: a verified-first page 2 over a date-ordered page 1
    // repeats and skips rows. The cursor carries the order; the window floor is gone because the keyset continues below it.
    state.tables = { jobs: Array.from({ length: 12 }, (_, i) => mk(i + 1, i % 2 === 0, 1)) };
    const first: any = await (await get(FILTERED)).json();
    state.queries = [];
    const res = await get(`${FILTERED}&cursor=${encodeURIComponent(String(first.nextCursor))}`);
    expect(res.status).toBe(200);
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0].gte).toHaveLength(0);
    expect(state.queries[0].orders).toEqual(["posted_at", "id"]);
    expect(state.queries[0].hasCursor).toBe(true);
    const body: any = await res.json();
    const cur: any = decodeCursor(String(body.nextCursor));
    expect(cur.dateOrder).toBe(true);
    expect(cur.verified).toBeUndefined();
  });

  it("walks every filtered row exactly once across pages, in one order", async () => {
    state.tables = { jobs: Array.from({ length: 12 }, (_, i) => mk(i + 1, i % 2 === 0, 1)) };
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 6 && (i === 0 || cursor); i++) {
      const url = cursor ? `${FILTERED}&cursor=${encodeURIComponent(cursor)}` : FILTERED;
      const body: any = await (await get(url)).json();
      seen.push(...body.jobs.map((j: any) => j.id));
      cursor = body.hasNextPage ? body.nextCursor : null;
    }
    expect(seen).toHaveLength(12);
    expect(new Set(seen).size).toBe(12);
    const dates = seen.map((id) => (state.tables.jobs as any[]).find((r) => r.id === id)!.posted_at as string);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it("a sparse recent window falls back to the full-set page so page 1 is never short", async () => {
    // Every match is older than the window: the windowed query returns nothing, the full query answers.
    state.tables = { jobs: Array.from({ length: 12 }, (_, i) => mk(i + 1, i % 2 === 0, PAGE_ONE_WINDOW_DAYS + 20)) };
    const res = await get(FILTERED);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.jobs).toHaveLength(4);
    expect(body.totalCountScope).toBe("matched");
    expect(state.queries).toHaveLength(2);
    expect(state.queries[0].gte).toHaveLength(1); // the window was tried first
    expect(state.queries[1].gte).toHaveLength(0); // then today's full-set page
    expect(state.queries[1].orders).toEqual(["verified", "posted_at", "id"]);
  });

  it("the floor helper is the only place the window length lives", () => {
    const now = Date.UTC(2026, 11, 10, 12, 0);
    expect(PAGE_ONE_WINDOW_DAYS).toBe(7);
    expect(pageOneWindowFloor(now)).toBe(new Date(now - 7 * 86_400_000).toISOString());
  });
});
