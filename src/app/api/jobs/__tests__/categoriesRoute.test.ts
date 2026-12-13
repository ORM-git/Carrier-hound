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
} = { rows: [], error: null, rpcRows: [], rpcError: null, calls: [] };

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

afterEach(() => { state.rows = []; state.error = null; state.rpcRows = []; state.rpcError = null; state.calls = []; });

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

  it("counts a chip by the set its click returns, not by the value stored in the row", async () => {
    // "security" resolves to "cyber-security" in the taxonomy, and the feed's cyber-security filter selects both
    // values. Counting the stored value alone is what made a chip say Healthcare 1 while the page returned 25 rows.
    state.rpcRows = counts([["security", 4], ["cyber-security", 6], ["data", 3]]);
    const { body } = await call();
    expect(body.categories.find((c: any) => c.id === "cyber-security").count).toBe(10);
    expect(body.categories.find((c: any) => c.id === "security").count).toBe(10);
    // The chip's id and label still come from the value the data writes; only the number changed. Both values get
    // the taxonomy's one name, so today the drawer can show that name twice - that duplicate is older than this
    // count and is reported, not silently collapsed here, because collapsing it would rename the settled chips.
    expect(body.categories.find((c: any) => c.id === "security").label).toBe("Cyber Security & InfoSec");
    expect(body.categories.find((c: any) => c.id === "data").count).toBe(3);
  });

  it("the scan path answers the same numbers as the function path for the same rows", async () => {
    const rows = [
      ...Array.from({ length: 4 }, () => ({ category: "security" })),
      ...Array.from({ length: 6 }, () => ({ category: "cyber-security" })),
      ...Array.from({ length: 3 }, () => ({ category: "data" })),
    ];
    state.rows = rows;
    state.rpcRows = counts([["security", 4], ["cyber-security", 6], ["data", 3]]);
    const fromFunction = (await call()).body.categories;
    state.rpcError = { code: "PGRST202", message: "Could not find the function public.job_category_counts" };
    const fromScan = (await call()).body.categories;
    expect(fromScan).toEqual(fromFunction);
    // Not a tautology: the scan counts rows through the spec, so it has to land on the resolved chip's number.
    expect(fromScan.find((c: any) => c.id === "cyber-security").count).toBe(10);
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
