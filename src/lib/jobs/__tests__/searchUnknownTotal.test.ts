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
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(
      JSON.stringify({ jobs: [], totalCount: null, degraded: true }), { status: 200 }
    ));
    vi.stubGlobal("fetch", fetchMock);
    // The option is `search`. It was `query` here, which type-checks as an unknown property on a fresh
    // object literal but is ignored at runtime, so the call went out as an ordinary recommended request
    // and this test proved nothing about the search path. The request assertions below are what keep it
    // on that path if a name changes again.
    const r = await getLiveJobs({ baseUrl: "http://t", search: "designer" });
    expect(r.totalCount).toBeNull();
    const requested = String(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(requested).toContain("/api/jobs/search");
    expect(requested).not.toContain("/api/jobs/recommended");
    expect(requested).toContain("q=designer");
  });
});
