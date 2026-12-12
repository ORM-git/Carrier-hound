import { afterEach, describe, expect, it, vi } from "vitest";

// A tiny chainable stand-in for the PostgREST builder: records the filters, returns the rows.
type Row = { category: string | null };
const state: { rows: Row[]; error: unknown; calls: string[] } = { rows: [], error: null, calls: [] };
const builder = () => {
  const b: any = {
    or: (v: string) => { state.calls.push(`or:${v}`); return b; },
    eq: (k: string, v: unknown) => { state.calls.push(`eq:${k}=${v}`); return b; },
    // PostgREST caps a single response at 1,000 rows whatever the caller asks for, and says nothing about it. The
    // stub enforces the same cap so a scan that asks for everything cannot look correct in a test.
    limit: (n: number) => {
      state.calls.push(`limit:${n}`);
      return Promise.resolve({ data: state.error ? null : state.rows.slice(0, Math.min(n, 1000)), error: state.error });
    },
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
  getSupabaseAdminClient: () => ({ from: (t: string) => { state.calls.push(`from:${t}`); return { select: () => builder() }; } }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => { throw new Error("no ctx in test"); } }));

import { GET } from "../categories/route";

const call = async (qs = "") => {
  const res = await GET(new Request(`http://t/api/jobs/categories${qs}`));
  return { status: res.status, body: await res.json() };
};

afterEach(() => { state.rows = []; state.error = null; state.calls = []; });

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

  it("counts the whole set, not the first 1,000 rows the database will hand back in one request", async () => {
    // The live failure: the route asked for 60,000 rows, got 1,000, and described those. Two categories appeared,
    // one of them empty, while the corpus held many more.
    state.rows = [
      ...Array.from({ length: 1200 }, () => ({ category: "engineering" })),
      ...Array.from({ length: 1300 }, () => ({ category: "data" })),
    ];
    const { body } = await call();
    expect(body.degraded).toBe(false);
    expect(body.approximate).toBe(false);
    expect(body.categories.find((c: any) => c.id === "engineering").count).toBe(1200);
    expect(body.categories.find((c: any) => c.id === "data").count).toBe(1300);
    // Read by paging, and never by one request for everything.
    expect(state.calls.some((c) => c.startsWith("range:"))).toBe(true);
    expect(state.calls).not.toContain("limit:60000");
  });
});
