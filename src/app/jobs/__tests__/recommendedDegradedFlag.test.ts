import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

const run = async (body: unknown, headers: Record<string, string> = {}) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers })));
  return getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
};

describe("recommended path: degraded 200", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("degraded + empty list is the degraded state, named, and not an error (owner, 15 Dec, via main)", async () => {
    // A slow pool is not an outage: the page shows the state, keeps the rows it has and the cursor it holds. It used to
    // be handed a bare "degraded" error, which the page painted as "couldn't load more".
    const r = await run({ jobs: [], totalCount: 0, degraded: "pool-timeout" });
    expect(r.isDegraded).toBe(true);
    expect(r.degradedReason).toBe("pool-timeout");
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(0);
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
  // Owner, 16 Dec: a degraded answer that carries rows has to name its cause, or the event it produces cannot be acted
  // on. Two things travel with it now: the reason, taken from the server's own header when the body did not name one,
  // and the route's own phase durations.
  it("carries the route's phase durations with a degraded answer, and only with one", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    const timing = "prepool;dur=81, pool;dur=8001, strict;dur=8020, total;dur=8100";
    const degraded = await run({ jobs, totalCount: 400, degraded: "pool-timeout" }, { "server-timing": timing });
    expect(degraded.serverTiming).toBe(timing);
    expect(degraded.degradedReason).toBe("pool-timeout");

    // A healthy answer carries no marks: the field exists to explain a degraded one, not to ride every response.
    const healthy = await run({ jobs, totalCount: 400 }, { "server-timing": timing });
    expect(healthy.serverTiming).toBeUndefined();
    expect(healthy.isDegraded).toBe(false);
  });

  it("names the reason from the server header when the body does not carry a name", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    // The shape that produced "degraded answer carried 25 rows: unnamed": degraded, but not by a string in the body.
    const r = await run({ jobs, totalCount: 400, degraded: true }, { "x-cm-degraded": "pool-timeout" });
    expect(r.isDegraded).toBe(true);
    expect(r.degradedReason).toBe("pool-timeout");
  });

  // Owner, 14 Dec: the two fallbacks need two different signals. A deadline fallback never ranked anything, so the
  // page says so in its notice and offers the retry. A pool fallback that widened the list carries ranked, scored rows
  // that mark themselves, so it must raise no notice at all - before this, every degraded answer with rows did.
  it("a pool fallback that widened the list raises no notice; a deadline fallback does", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    const pool = await run({ jobs, totalCount: 400, degraded: "pool-timeout" });
    // Main, 15 Dec: the reason is NAMED here now, not absent. A named reason is strictly more information, and the
    // notice is gated separately by widerSet, which stays deadline-fallback only and is asserted on the line above.
    // The absence was not neutral: a degraded answer with rows and no reason is what produced "degraded answer
    // carried 25 rows: unnamed" on a real reader's page (Sentry CAREERMONKE-9, 20:37, build 8e69cf9f), because the
    // page reports that answer through reportNonDeadlineDegradedAnswer, whose fallback name is "unnamed".
    expect(pool.widerSet).toBeUndefined();
    expect(pool.degradedReason).toBe("pool-timeout");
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

  it("a pool-timeout 200 with no rows is not retried: it is a state, and one request is enough", async () => {
    // Reversed on the owner's word, 15 Dec, via main: the press must not be spent on a second request that a slow pool
    // cannot make succeed either. The reader keeps their rows, the cursor and the way forward; the answer names the state.
    const fetchMock = queue([
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
      { jobs: Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: 400 },
    ]);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.jobs).toHaveLength(0);
    expect(r.isDegraded).toBe(true);
    expect(r.degradedReason).toBe("pool-timeout");
    expect(r.error).toBeUndefined();
  });

  it("a degraded empty answer costs exactly one request, and never becomes the anonymous error", async () => {
    const fetchMock = queue([
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
    ]);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.isDegraded).toBe(true);
    expect(r.degradedReason).toBe("pool-timeout");
    expect(r.error).toBeUndefined();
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
