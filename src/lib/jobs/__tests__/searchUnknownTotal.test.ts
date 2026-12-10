// Owner 10 Dec: the search API now says null when it does not know the total. The client must not turn that
// back into a number, and rows.length is a number like any other. A degraded body's total stays unknown.
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs, resolveSearchTotal } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));
afterEach(() => { vi.unstubAllGlobals(); });

describe("a degraded search answer's total stays unknown", () => {
  it("resolveSearchTotal keeps null instead of substituting the row count", () => {
    expect(resolveSearchTotal({ totalCount: null, jobs: [{}, {}] }).totalCount).toBeNull();
    expect(resolveSearchTotal({ totalCount: 259, jobs: [] }).totalCount).toBe(259);
    expect(resolveSearchTotal({ totalCountScope: "unfiltered_estimate", totalCount: 0 }).totalCount).toBe(0);
  });

  it("a degraded search body reaches the caller with a null total", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ jobs: [], totalCount: null, degraded: true }), { status: 200 }
    )));
    const r = await getLiveJobs({ baseUrl: "http://t", query: "designer" });
    expect(r.totalCount).toBeNull();
  });
});
