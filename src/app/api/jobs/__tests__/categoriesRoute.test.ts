import { afterEach, describe, expect, it, vi } from "vitest";

// A tiny chainable stand-in for the PostgREST builder: records the filters, returns the rows.
type Row = { category: string | null };
type CountRow = { category: string | null; job_count: number; total_jobs: number };
const state: {
  rows: Row[];
  error: unknown;
  rpcRows: CountRow[] | null;
  rpcError: unknown;
  calls: string[];
  /** The stored-counts row, when a cell wants one. `null` means the snapshot table answered no row. */
  snapshot: { rows: unknown; computed_at: string } | null;
} = { rows: [], error: null, rpcRows: [], rpcError: null, calls: [], snapshot: null };

const builder = () => {
  const b: any = {
    or: (v: string) => { state.calls.push(`or:${v}`); return b; },
    eq: (k: string, v: unknown) => { state.calls.push(`eq:${k}=${v}`); return b; },
    order: (k: string, o: unknown) => { state.calls.push(`order:${k}:${JSON.stringify(o)}`); return b; },
    // PostgREST caps a single response at 1,000 rows whatever the caller asks for, and says nothing about it. The
    // stub enforces the same cap so a scan that asks for everything cannot look correct in a test.
    limit: (n: number) => {
      state.calls.push(`limit:${n}`);
      return Promise.resolve({ data: state.error ? null : state.rows.slice(0, Math.min(n, 1000)), error: state.error });
    },
    maybeSingle: () => Promise.resolve({ data: state.snapshot, error: null }),
    range: (from: number, to: number) => {
      state.calls.push(`range:${from}-${to}`);
      const end = Math.min(to + 1, from + 1000);
      return Promise.resolve({ data: state.error ? null : state.rows.slice(from, end), error: state.error });
    },
  };
  return b;
};
vi.mock("@/lib/ai/serviceHandler", () => ({
  getRuntimeEnv: () => undefined,
  getSupabaseAdminClient: () => ({
    from: (t: string) => { state.calls.push(`from:${t}`); return { select: () => builder() }; },
    rpc: (name: string, args: unknown) => {
      state.calls.push(`rpc:${name}:${JSON.stringify(args)}`);
      return Promise.resolve({ data: state.rpcError ? null : state.rpcRows, error: state.rpcError });
    },
  }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => { throw new Error("no ctx in test"); } }));

import { GET } from "../categories/route";

const call = async (qs = "") => {
  const res = await GET(new Request(`http://t/api/jobs/categories${qs}`));
  return { status: res.status, body: await res.json() };
};

/** What the database function answers: one row per category, plus the total across them. */
const counts = (entries: Array<[string, number]>): CountRow[] => {
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  return entries.map(([category, n]) => ({ category, job_count: n, total_jobs: total }));
};

afterEach(() => {
  state.snapshot = null;
  state.rows = [];
  state.error = null;
  state.rpcRows = [];
  state.rpcError = null;
  state.calls = [];
  // The cache stub must not leak into the next case: a hit would answer every later request from it.
  delete (globalThis as any).caches;
});

describe("GET /api/jobs/categories", () => {
  it("counts in the database, one call, and returns the data's categories with the taxonomy's labels", async () => {
    state.rpcRows = counts([["engineering", 5], ["data", 3], ["retail", 1], ["other", 1]]);
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.degraded).toBe(false);
    // Exact by construction: the function groups the whole filtered set, so nothing is a floor.
    expect(body.approximate).toBe(false);
    expect(body.source).toBe("function");
    expect(body.categories.map((c: any) => c.id)).toEqual(["engineering", "data", "retail", "other"]);
    expect(body.categories.find((c: any) => c.id === "data")).toEqual({ id: "data", label: "Data Science & Analytics", count: 3 });
    // One round trip, and no row scan.
    expect(state.calls.filter((c) => c.startsWith("rpc:")).length).toBe(1);
    expect(state.calls.some((c) => c.startsWith("range:") || c.startsWith("limit:"))).toBe(false);
  });

  it("returns the whole distribution, not a page of it", async () => {
    // Eighteen categories, the number the drawer is supposed to offer.
    const entries: Array<[string, number]> = [
      ["engineering", 2249], ["data", 221], ["ai", 1000], ["sales", 410], ["marketing", 380],
      ["finance", 300], ["operations", 290], ["design", 250], ["product", 240], ["hr", 200],
      ["legal", 150], ["support", 140], ["healthcare", 130], ["education", 120], ["hospitality", 110],
      ["retail", 100], ["construction", 90], ["other", 80],
    ];
    state.rpcRows = counts(entries);
    const { body } = await call();
    expect(body.categories).toHaveLength(18);
    for (const [id, n] of entries) expect(body.categories.find((c: any) => c.id === id).count).toBe(n);
    // The parts add up to the total the function reports.
    const total = body.categories.reduce((sum: number, c: any) => sum + c.count, 0);
    expect(total).toBe(entries.reduce((sum, [, n]) => sum + n, 0));
  });

  it("passes the reader's filters to the function, and nothing when there are none", async () => {
    await call("?countryCode=IN&jobType=full-time");
    expect(state.calls).toContain('rpc:job_category_counts:{"p_country_code":"IN","p_job_type":"full-time"}');
    state.calls = [];
    await call();
    expect(state.calls).toContain('rpc:job_category_counts:{"p_country_code":null,"p_job_type":null}');
  });

  it("a null category counts as Other rather than vanishing", async () => {
    state.rpcRows = counts([[null as unknown as string, 2], ["data", 1]]);
    const { body } = await call();
    expect(body.categories.find((c: any) => c.id === "other").count).toBe(2);
  });

  it("offers no category at all when the count cannot be read, rather than a stale hand-kept list", async () => {
    state.rpcError = { message: "boom" };
    const { body } = await call();
    expect(body).toEqual({ categories: [], degraded: true, approximate: false, source: "function" });
  });

  it("a missing function is loud, and the scan it falls back to is marked as a floor", async () => {
    // Deployment fault, not a normal path: the function has not been applied yet.
    state.rpcError = { code: "PGRST202", message: "Could not find the function public.job_category_counts(p_country_code, p_job_type)" };
    state.rows = [
      ...Array.from({ length: 1200 }, () => ({ category: "engineering" })),
      ...Array.from({ length: 1300 }, () => ({ category: "data" })),
    ];
    const { body } = await call();
    expect(body.degraded).toBe(false);
    // A scan is a floor, never a count, and it says which path answered.
    expect(body.approximate).toBe(true);
    expect(body.source).toBe("scan");
    // It still reads the whole set it is allowed to read, by paging and in a stable order.
    expect(body.categories.find((c: any) => c.id === "engineering").count).toBe(1200);
    expect(body.categories.find((c: any) => c.id === "data").count).toBe(1300);
    expect(state.calls.some((c) => c.startsWith("range:"))).toBe(true);
    expect(state.calls).toContain('order:id:{"ascending":true}');
    expect(state.calls).not.toContain("limit:60000");
  });
});

describe("the catalog is cached by the route itself", () => {
  it("answers a warm call from the edge cache without counting again", async () => {
    // Live 12 Dec: the response carried s-maxage and still came back cf-cache-status: DYNAMIC, so the route stores it.
    const stored = JSON.stringify({ categories: [{ id: "data", label: "Data", count: 9 }], degraded: false, approximate: false, source: "function" });
    (globalThis as any).caches = {
      default: {
        match: async () => new Response(stored, { headers: { "content-type": "application/json" } }),
        put: async () => { throw new Error("a warm hit must not write"); },
      },
    };
    const res = await GET(new Request("http://t/api/jobs/categories?countryCode=IN"));
    const body = await res.json();
    expect(body.categories).toEqual([{ id: "data", label: "Data", count: 9 }]);
    expect(state.calls).toEqual([]);
  });

  it("never stores a failed read, so a blip cannot be served for the rest of the TTL", async () => {
    const put: string[] = [];
    (globalThis as any).caches = { default: { match: async () => undefined, put: async () => { put.push("put"); } } };
    state.rpcError = { message: "boom" };
    const res = await GET(new Request("http://t/api/jobs/categories"));
    const body = await res.json();
    expect(body.degraded).toBe(true);
    expect(put).toEqual([]);
  });
});

// 28 Dec 2026. `job_category_counts` with a null country is the case idx_jobs_active_country_category cannot serve, so it
// is a full scan over the corpus - and null/null is the pair the drawer opens with. The stored counts answer instead, and
// the RPC stays as the fallback for a row that is absent, unreadable or stale.
describe("the stored counts answer first, and the RPC is the fallback", () => {
  const snapshotRow = (computedAt: Date, rows: Array<{ category: string; job_count: number }>) => ({
    rows,
    computed_at: computedAt.toISOString(),
  });

  it("serves the stored counts without calling the function, and says so", async () => {
    state.snapshot = snapshotRow(new Date(), [{ category: "engineering", job_count: 120 }, { category: "design", job_count: 30 }]);
    const { status, body } = await call("");
    expect(status).toBe(200);
    expect(body.source).toBe("snapshot");
    const byId = (id: string) => body.categories.find((c: any) => c.id === id)?.count;
    expect(byId("engineering")).toBe(120);
    expect(byId("design")).toBe(30);
    expect(state.calls.filter((c) => c.startsWith("rpc:"))).toEqual([]);
  });

  it("falls back to the function when there is no stored row, and says which answered", async () => {
    state.snapshot = null;
    state.rpcRows = [{ category: "engineering", job_count: 7, total_jobs: 7 }];
    const { body } = await call("");
    expect(body.source).toBe("function");
    expect(body.categories.find((c: any) => c.id === "engineering")?.count).toBe(7);
    expect(state.calls.some((c) => c.startsWith("rpc:job_category_counts"))).toBe(true);
  });

  it("ignores a stored row that is past its freshness window", async () => {
    state.snapshot = snapshotRow(new Date(Date.now() - 7 * 60 * 60 * 1000), [{ category: "engineering", job_count: 999 }]);
    state.rpcRows = [{ category: "engineering", job_count: 7, total_jobs: 7 }];
    const { body } = await call("");
    expect(body.source).toBe("function");
    expect(body.categories.find((c: any) => c.id === "engineering")?.count).toBe(7);
  });
});
