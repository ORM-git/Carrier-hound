import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Smarter search (stages B/C)
// Timeout-only fallback: when the verified-first list query hits a statement timeout (57014), the handler retries ONCE in
// posted_at order and puts verified rows first inside the window in app code. A normal search keeps today's ordering.
// (harness copied from listSelectCompaniesJoin.test.ts)
// Row 9 original note: signed-in Free sees salary on the single-job detail. The unmasking is only real if the
// non-Pro service-key detail query actually selects the salary columns, so this spies the select list
// the real handler sends for ?id= and also checks the response for Free, guest and Pro.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  selects: [] as Array<{ table: string; cols: string }>,
  queries: [] as Array<{ table: string; orders: string[]; limit: number | null; hasCursor: boolean }>,
  ors: [] as string[][],
  signals: [] as AbortSignal[],
  responder: null as null | ((ors: string[], table: string) => any[] | "error"),
  failVerifiedOrder: false,
  failAlways: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const q = { table, orders: [] as string[], limit: null as number | null, hasCursor: false };
    const myOrs: string[] = [];
    let recorded = false;
    const run = () => {
      if (table.startsWith("jobs") && !recorded) { recorded = true; state.queries.push(q); state.ors.push(myOrs); }
      if (table.startsWith("jobs") && state.responder) {
        const r = state.responder(myOrs, table);
        if (r === "error") return { data: null, count: null, error: { code: "XX000", message: "boom" } };
        return { data: r, count: r.length, error: null };
      }
      if (table.startsWith("jobs") && (state.failAlways || (state.failVerifiedOrder && q.orders.includes("verified")))) {
        return { data: null, count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      }
      const data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => (state.selects.push({ table, cols: String(cols) }), b);
        if (prop === "abortSignal") return (sig: AbortSignal) => (state.signals.push(sig), b);
        if (prop === "order") return (c: string) => (q.orders.push(c), b);
        if (prop === "limit") return (n: number) => ((q.limit = n), b);
        if (prop === "or") return (f: string) => (myOrs.push(f), /posted_at\.lt/.test(f) && (q.hasCursor = true), b);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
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

const ID = "22222222-2222-4222-8222-222222222222";
const mk = (n: number, verified: boolean) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, title: `Role ${n}`, company: "Acme", location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified,
  posted_at: new Date(Date.UTC(2026, 11, 8, 12, 0) - n * 3600e3).toISOString(), created_at: new Date().toISOString(),
  top_keywords: [], company_id: "co_1", status: "active", is_active: true,
});

// Owner, 13 Dec 15:04 ("login jaroori he"): the feed requires a session, so a call that used to be a guest is
// now signed in as "tok-free" and asks for eligibility=off, so the set under test stays the one this file asserts.
const req = (url: string, token?: string) =>
  token
    ? new Request(url, { headers: { Authorization: `Bearer ${token}` } })
    : new Request(url + (url.includes("?") ? "&" : "?") + "eligibility=off", { headers: { Authorization: "Bearer tok-free" } });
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
  state.users = {
    "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} },
    "tok-pro": { id: "u_pro", email: "pro@example.com", user_metadata: {} },
  };
  state.queries = [];
  state.ors = [];
  state.signals = [];
  state.responder = null;
  state.failVerifiedOrder = false;
  state.failAlways = false;
  state.tables = {
    jobs: [mk(1, false), mk(2, true), mk(3, false), mk(4, true), mk(5, false)], subscriptions: [],
    jobs_public: [mk(1, false), mk(2, true), mk(3, false), mk(4, true), mk(5, false)],
  };
});


const get = (qs: string) => search(req(`http://localhost/api/jobs/search?${qs}`));

const isExact = (ors: string[]) => ors.some((o) => o.includes("location.ilike"));
const isTitleOnly = (ors: string[]) => ors.some((o) => o.startsWith("title.ilike") && !o.includes("location.ilike"));
const row = (n: number, title: string) => ({ ...mk(n, false), title });

describe("smarter search: short first page topped up with related titles", () => {
  it("exact rows first, related rows appended and deduped, no payload field added, total = shown rows", async () => {
    state.responder = (ors) => (isExact(ors) ? [row(1, "Photographer")] : isTitleOnly(ors) ? [row(1, "Photographer"), row(2, "Videographer"), row(3, "Photo Editor")] : []);
    const res = await get("pageSize=5&q=photographer");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.map((j: any) => j.title)).toEqual(["Photographer", "Videographer", "Photo Editor"]);
    expect(body.totalCount).toBeNull(); // FEED_NO_COUNT: the rows are the claim
    expect(body.hasNextPage).toBe(false);
    expect(Object.keys(body).sort()).not.toContain("relatedMatch");
    // stage B query is title-only: never company, description, location or category
    const bOr = state.ors.find((o) => isTitleOnly(o))!.join(" ");
    expect(bOr).not.toMatch(/company|description|location|category/);
  });
  it("the related query is sent with an AbortSignal that is not aborted when it finishes in budget", async () => {
    state.responder = (ors) => (isExact(ors) ? [row(1, "Photographer")] : [row(2, "Videographer")]);
    await get("pageSize=5&q=photographer");
    expect(state.signals).toHaveLength(1);
    expect(state.signals[0].aborted).toBe(false);
  });
  it("related stage fails: exact rows only, still 200", async () => {
    state.responder = (ors) => (isExact(ors) ? [row(1, "Photographer")] : "error");
    const res = await get("pageSize=5&q=photographer");
    expect(res.status).toBe(200);
    expect((await res.json()).jobs.map((j: any) => j.title)).toEqual(["Photographer"]);
  });
  it("zero exact and zero related: stage C returns latest title-token matches, never an error", async () => {
    let titleOnlyCalls = 0;
    state.responder = (ors) => {
      if (isExact(ors)) return [];
      titleOnlyCalls++;
      return titleOnlyCalls === 1 ? [] : [row(7, "Wedding Photo Lead")];
    };
    const res = await get("pageSize=5&q=photographer");
    expect(res.status).toBe(200);
    expect((await res.json()).jobs.map((j: any) => j.title)).toEqual(["Wedding Photo Lead"]);
    expect(titleOnlyCalls).toBe(2);
  });
  it("a full first page runs no extra query", async () => {
    state.responder = () => [row(1, "a"), row(2, "b"), row(3, "c"), row(4, "d"), row(5, "e"), row(6, "f")];
    const res = await get("pageSize=5&q=photographer");
    expect(res.status).toBe(200);
    expect(state.queries).toHaveLength(1);
  });
  it("page 2 never runs the related top-up", async () => {
    state.responder = (ors) => (isExact(ors) ? [row(1, "Photographer")] : [row(2, "Videographer")]);
    await get("pageSize=5&page=2&q=photographer");
    expect(state.ors.some((o) => isTitleOnly(o))).toBe(false);
  });
  it("no text query: no related query", async () => {
    state.responder = () => [row(1, "a")];
    await get("pageSize=5");
    expect(state.queries).toHaveLength(1);
  });
});
