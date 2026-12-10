import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

const run = async (body: unknown) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
  return getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
};

describe("recommended path: degraded 200", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("degraded + empty list is the retry state (isDegraded true, error degraded)", async () => {
    const r = await run({ jobs: [], totalCount: 0, degraded: "pool-timeout" });
    expect(r.isDegraded).toBe(true);
    expect(r.error).toBe("degraded");
  });
  it("degraded + a short partial list (cannot fill a page) is the retry state, never an end-of-list", async () => {
    for (const n of [1, 13]) {
      const r = await run({ jobs: Array.from({ length: n }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: n, degraded: "pool-timeout" });
      expect(r.isDegraded).toBe(true);
      expect(r.error).toBe("degraded");
    }
  });
  it("degraded + a full page still renders (isDegraded false, list kept)", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    const r = await run({ jobs, totalCount: 1000, degraded: "pool-timeout" });
    expect(r.isDegraded).toBe(false);
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(25);
  });
  it("healthy response is unchanged", async () => {
    const r = await run({ jobs: [{ id: "j1", title: "Marketing Manager", company: "Acme" }], totalCount: 1 });
    expect(r.isDegraded).toBe(false);
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(1);
  });
});

describe("recommended path: a degraded answer that cannot fill a page is final (owner 10 Dec)", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const queue = (bodies: unknown[]) => {
    const fn = vi.fn(async () => new Response(JSON.stringify(bodies.shift()), { status: 200 }));
    vi.stubGlobal("fetch", fn);
    return fn;
  };

  // Owner 9 Dec was that the feed sat on a skeleton and never showed jobs. Re-issuing the same request and
  // getting the same empty answer does not serve that report: it doubles the wait and still shows nothing. One
  // request, then the retry state, and the user's own tap issues the second request.
  it("a pool-timeout 200 with no rows is ONE request and the retry state", async () => {
    const fetchMock = queue([
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
      { jobs: Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: 400 },
    ]);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.isDegraded).toBe(true);
    expect(r.error).toBe("degraded");
    expect(r.jobs).toHaveLength(0);
  });

  it("a degraded answer that carries rows renders them and is not retried", async () => {
    const fetchMock = queue([
      { jobs: Array.from({ length: 13 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: 13, degraded: "pool-timeout" },
    ]);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.jobs).toHaveLength(13);
    expect(r.isDegraded).toBe(true);
  });

  it("a stall or transport failure keeps its one bounded retry (that is not a server answer)", async () => {
    const fn = vi.fn(async () => { throw new Error("network"); });
    vi.stubGlobal("fetch", fn);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    // Three, not one: the stall guard retries a transport failure once inside the first attempt, and the outer
    // path makes one more attempt. That is the shape this PR leaves alone - it is about a server ANSWER, not a
    // missing one - and it is pinned here so a later change has to say what it did.
    expect(fn).toHaveBeenCalledTimes(3);
    expect(r.isDegraded).toBe(true);
  });

  it("403 is final: no retry", async () => {
    const fn = vi.fn(async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }));
    vi.stubGlobal("fetch", fn);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(r.error).toBe("forbidden");
  });
});
