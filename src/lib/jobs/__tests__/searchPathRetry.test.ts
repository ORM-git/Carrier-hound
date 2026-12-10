import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

// The plain list (search and the public feed) had no retry: a 500 or a dropped connection fell through to the
// public-preview fallback, which answers a narrower question than the one asked. One retry of the same request
// first, then the fallback exactly as before, and never a second retry.

const ok = (n = 3) =>
  new Response(JSON.stringify({ jobs: Array.from({ length: n }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: n }), { status: 200 });

// Count requests to the search endpoint, not every fetch in the process. When the search request fails and no
// retry follows, getLiveJobs falls through to the direct jobs_public query, and the Supabase client issues its
// own fetch for that. That request is not a second search attempt: counting it made these tests pass on a
// machine with no Supabase env vars (client construction throws, no request) and fail wherever they are set.
const searchRequests = (fn: any) =>
  fn.mock.calls.filter(([url]: [any]) => String(url).includes("/api/jobs/search")).length;

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("plain list: one retry on a server error", () => {
  it("retries a 500 once and renders the second answer", async () => {
    const fn = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(ok());
    vi.stubGlobal("fetch", fn);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchRequests(fn)).toBe(2);
    expect(res.jobs).toHaveLength(3);
    expect(res.isDegraded).toBeFalsy();
  });

  it("does not retry a 403", async () => {
    const fn = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 403 }));
    vi.stubGlobal("fetch", fn);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchRequests(fn)).toBe(1);
    expect(res.error).toBe("forbidden");
  });

  it("retries a dropped connection once", async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error("fetch failed"))
      .mockResolvedValueOnce(ok(1));
    vi.stubGlobal("fetch", fn);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchRequests(fn)).toBe(2);
    expect(res.jobs).toHaveLength(1);
  });

  it("makes exactly two requests when the retry is the one that throws", async () => {
    const fn = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockRejectedValueOnce(new Error("fetch failed"));
    vi.stubGlobal("fetch", fn);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchRequests(fn)).toBe(2);
    expect(res.isDegraded).toBe(true);
  });

  it("makes exactly two requests when the first request throws and the retry answers 500", async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error("fetch failed"))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fn);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchRequests(fn)).toBe(2);
    expect(res.isDegraded).toBe(true);
  });

  it("does not retry a 503: the route's own degraded answer is not second-guessed", async () => {
    const fn = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ degraded: "pool-timeout" }), { status: 503 }));
    vi.stubGlobal("fetch", fn);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchRequests(fn)).toBe(1);
    expect(res.isDegraded).toBe(true);
  });

  it("does not retry after the caller aborted", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const fn = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fn);

    await getLiveJobs({ baseUrl: "http://t", sortBy: "newest", signal: ctrl.signal });

    expect(searchRequests(fn)).toBe(1);
  });
});
