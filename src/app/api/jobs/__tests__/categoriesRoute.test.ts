import { afterEach, describe, expect, it, vi } from "vitest";

// A tiny chainable stand-in for the PostgREST builder: records the filters, returns the rows.
type Row = { category: string | null };
const state: {
  rows: Row[];
  error: unknown;
  calls: string[];
  /** Rows from the grouped count, and whether that call failed (the function not applied yet answers PGRST202). */
  rpcRows: Array<{ category: string | null; n: number }> | null;
  rpcError: unknown;
  rpcArgs: unknown[];
} = { rows: [], error: null, calls: [], rpcRows: null, rpcError: { code: "PGRST202" }, rpcArgs: [] };
const builder = () => {
  const b: any = {
    or: (v: string) => { state.calls.push(`or:${v}`); return b; },
    eq: (k: string, v: unknown) => { state.calls.push(`eq:${k}=${v}`); return b; },
    limit: (n: number) => { state.calls.push(`limit:${n}`); return Promise.resolve({ data: state.error ? null : state.rows, error: state.error }); },
    // PostgREST pages with range(from,to), inclusive. The route pages because a response is capped at 1000 rows
    // whatever limit is asked for.
    range: (from: number, to: number) => {
      state.calls.push(`range:${from}-${to}`);
      return Promise.resolve({ data: state.error ? null : state.rows.slice(from, to + 1), error: state.error });
    },
  };
  return b;
};
vi.mock("@/lib/ai/serviceHandler", () => ({
  getRuntimeEnv: () => undefined,
  getSupabaseAdminClient: () => ({
    from: (t: string) => { state.calls.push(`from:${t}`); return { select: () => builder() }; },
    rpc: (fn: string, args: unknown) => {
      state.calls.push(`rpc:${fn}`);
      state.rpcArgs.push(args);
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

afterEach(() => {
  state.rows = [];
  state.error = null;
  state.calls = [];
  state.rpcRows = null;
  state.rpcError = { code: "PGRST202" };
  state.rpcArgs = [];
  delete (globalThis as any).caches;
});

describe("GET /api/jobs/categories", () => {
  it("returns the data's categories, Data among them, with the taxonomy's labels", async () => {
    state.rows = [
      ...Array.from({ length: 5 }, () => ({ category: "engineering" })),
      ...Array.from({ length: 3 }, () => ({ category: "data" })),
      { category: "other" },
      { category: "retail" },
    ];
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.degraded).toBe(false);
    expect(body.categories.map((c: any) => c.id)).toEqual(["engineering", "data", "retail", "other"]);
    expect(body.categories.find((c: any) => c.id === "data")).toEqual({ id: "data", label: "Data Science & Analytics", count: 3 });
  });

  it("counts under the reader's own filters and the feed's visibility rule", async () => {
    state.rows = [{ category: "hospitality" }];
    await call("?countryCode=IN&jobType=full-time");
    expect(state.calls).toContain("from:jobs_public");
    expect(state.calls).toContain("eq:country_code=IN");
    expect(state.calls).toContain("eq:job_type=full-time");
    expect(state.calls).toContain("eq:is_active=true");
    expect(state.calls.some((c) => c.startsWith("or:source_type.is.null"))).toBe(true);
  });

  it("takes the grouped count when the database can give it, so the 1000-row cap cannot truncate the list", async () => {
    // The cap is the whole bug: a single read of the corpus came back as 1000 rows of one category. The grouped
    // count answers the same question in a handful of rows, so it is preferred whenever the function is applied.
    state.rpcError = null;
    state.rpcRows = [
      { category: "ai", n: 4310 },
      { category: "engineering", n: 2249 },
      { category: "data", n: 221 },
      { category: null, n: 7 },
    ];
    const { body } = await call("?countryCode=IN&jobType=full-time");
    expect(state.calls.filter((c) => c.startsWith("rpc:"))).toEqual(["rpc:jobs_category_counts"]);
    expect(state.rpcArgs[0]).toEqual({ p_country_code: "IN", p_job_type: "full-time" });
    expect(state.calls.some((c) => c.startsWith("from:"))).toBe(false);
    expect(body.categories.map((c: any) => [c.id, c.count])).toEqual([["ai", 4310], ["engineering", 2249], ["data", 221], ["other", 7]]);
  });

  it("counts for itself when the grouped count is not applied yet, instead of showing nothing", async () => {
    state.rpcError = { code: "PGRST202", message: "Could not find the function" };
    state.rows = [{ category: "data" }, { category: "data" }, { category: "ai" }];
    const { body } = await call();
    expect(state.calls).toContain("rpc:jobs_category_counts");
    expect(state.calls).toContain("from:jobs_public");
    expect(body.degraded).toBe(false);
    expect(body.categories.map((c: any) => [c.id, c.count])).toEqual([["data", 2], ["ai", 1], ["other", 0]]);
  });

  it("reads past the 1000-row response cap, so an unfiltered call lists every category the data has", async () => {
    // Live 12 Dec: the unfiltered call answered {ai: 1000, other: 0} - two options - because PostgREST returns at
    // most 1000 rows per request and the scan stopped there. With a country+jobType filter that fit under the cap it
    // answered all 18, which is why the same endpoint looked correct in one place and broken in another.
    state.rows = [
      ...Array.from({ length: 1000 }, () => ({ category: "ai" })),
      { category: "data" },
      { category: "engineering" },
    ];
    const { body } = await call();
    expect(state.calls.filter((c) => c.startsWith("range:"))).toEqual(["range:0-999", "range:1000-1999"]);
    expect(body.categories.map((c: any) => c.id).sort()).toEqual(["ai", "data", "engineering", "other"]);
    expect(body.categories.find((c: any) => c.id === "ai").count).toBe(1000);
  });

  it("stops after four pages and says the counts are a floor instead of paying for an exact answer", async () => {
    // A cold unfiltered call cannot read the whole corpus inside a request budget. Four pages, then approximate:true.
    // The old route read one page and reported approximate:false - a truncation presented as a total.
    state.rows = Array.from({ length: 5000 }, (_, i) => ({ category: i < 4000 ? "ai" : "data" }));
    const { body } = await call();
    expect(state.calls.filter((c) => c.startsWith("range:"))).toEqual([
      "range:0-999", "range:1000-1999", "range:2000-2999", "range:3000-3999",
    ]);
    expect(body.approximate).toBe(true);
  });

  it("answers a warm call from the edge cache without counting again", async () => {
    // Live 12 Dec: a response carrying s-maxage still came back cf-cache-status: DYNAMIC, so the route stores its own.
    const stored = JSON.stringify({ categories: [{ id: "data", label: "Data", count: 9 }], degraded: false, approximate: false });
    const put: string[] = [];
    (globalThis as any).caches = {
      default: {
        match: async () => new Response(stored, { headers: { "content-type": "application/json" } }),
        put: async (_r: Request, _res: Response) => { put.push("put"); },
      },
    };
    const { body } = await call("?countryCode=IN");
    expect(body.categories).toEqual([{ id: "data", label: "Data", count: 9 }]);
    expect(state.calls).toEqual([]);
    expect(put).toEqual([]);
  });

  it("never stores a failed read, so a blip cannot be served for the rest of the TTL", async () => {
    const put: string[] = [];
    (globalThis as any).caches = {
      default: {
        match: async () => undefined,
        put: async () => { put.push("put"); },
      },
    };
    state.error = { message: "boom" };
    const { body } = await call();
    expect(body.degraded).toBe(true);
    expect(put).toEqual([]);
  });

  it("a null category counts as Other rather than vanishing", async () => {
    state.rows = [{ category: null }, { category: "" }, { category: "data" }];
    const { body } = await call();
    expect(body.categories.find((c: any) => c.id === "other").count).toBe(2);
  });

  it("offers no category at all when the count cannot be read, rather than a stale hand-kept list", async () => {
    state.error = { message: "boom" };
    const { body } = await call();
    expect(body).toEqual({ categories: [], degraded: true, approximate: false });
  });
});
