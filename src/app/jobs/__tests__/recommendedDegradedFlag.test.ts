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
  // Reversed on the owner's word, 11 Dec (QA live): a 200 that carries rows renders its rows, degraded or not.
  // The block is for zero rows. Previously a short degraded page counted as the retry state and painted the
  // failure UI over real rows, which is what QA screenshotted.
  it("degraded + a short partial list renders its rows, marked degraded, never the block", async () => {
    for (const n of [1, 13]) {
      const r = await run({ jobs: Array.from({ length: n }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: n, degraded: "pool-timeout" });
      expect(r.jobs).toHaveLength(n);
      // Owner, 14 Dec: isDegraded is set whenever the server answered degraded, rows or not. A degraded page that
      // carried 25 rows used to look like a normal list to the client, so nothing downstream could mark it.
      expect(r.isDegraded).toBe(true);
      expect(r.error).toBeUndefined();
    }
  });
  it("degraded + a full page still renders, and still says it was degraded", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    const r = await run({ jobs, totalCount: 1000, degraded: "pool-timeout" });
    // A full page is not a clean page: the answer still came from the degraded pool (owner, 14 Dec).
    expect(r.isDegraded).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(25);
  });
  // Owner, 14 Dec: the two fallbacks need two different signals. A deadline fallback never ranked anything, so the
  // page says so in its notice and offers the retry. A pool fallback that widened the list carries ranked, scored rows
  // that mark themselves, so it must raise no notice at all - before this, every degraded answer with rows did.
  it("a pool fallback that widened the list raises no notice; a deadline fallback does", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    const pool = await run({ jobs, totalCount: 400, degraded: "pool-timeout" });
    expect(pool.widerSet).toBeUndefined();
    expect(pool.degradedReason).toBeUndefined();
    expect(pool.isDegraded).toBe(true);
    const deadline = await run({ jobs, totalCount: 400, degraded: "deadline-fallback" });
    expect(deadline.widerSet).toBe(true);
    expect(deadline.degradedReason).toBe("deadline-fallback");
    expect(deadline.isDegraded).toBe(true);
  });
  it("healthy response is unchanged", async () => {
    const r = await run({ jobs: [{ id: "j1", title: "Marketing Manager", company: "Acme" }], totalCount: 1 });
    expect(r.isDegraded).toBe(false);
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(1);
  });
});

describe("recommended path: one retry for a degraded answer that cannot fill a page (owner report 9 Dec)", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const queue = (bodies: unknown[]) => {
    const fn = vi.fn(async () => new Response(JSON.stringify(bodies.shift()), { status: 200 }));
    vi.stubGlobal("fetch", fn);
    return fn;
  };

  it("a pool-timeout 200 with no rows is retried once, and the second answer renders", async () => {
    const fetchMock = queue([
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
      { jobs: Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: 400 },
    ]);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.jobs).toHaveLength(25);
    expect(r.isDegraded).toBe(false);
    expect(r.error).toBeUndefined();
  });

  it("two degraded empty answers make exactly two requests and stay the retry state", async () => {
    const fetchMock = queue([
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
    ]);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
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
    // Rows in hand means no block, but the answer was still degraded, so the flag is set (owner, 14 Dec).
    expect(r.isDegraded).toBe(true);
    expect(r.error).toBeUndefined();
  });

  it("403 is final: no retry", async () => {
    const fn = vi.fn(async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }));
    vi.stubGlobal("fetch", fn);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(r.error).toBe("forbidden");
  });
});
