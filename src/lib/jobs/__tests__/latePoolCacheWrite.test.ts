// The late pool-cache write, behaviourally (30 Dec 2026).
//
// The state this exists to break: a pool read that misses its deadline writes nothing, so the next load misses again
// and pays the same four seconds, while a read that beats the clock writes once and then hits for the whole TTL. These
// cells pin the four things that make the late write safe to run after the response has gone out - it writes what the
// healthy path would have written, it writes nothing from a read that failed or came back empty, it never rejects, and
// a failing write is swallowed.
import { describe, expect, it, vi } from "vitest";
import { lateWriteStats, scheduleLatePoolCacheWrite } from "@/lib/jobs/latePoolCacheWrite";

const rows = [{ id: "fx-1" }, { id: "fx-2" }];

describe("a pool read that lands after its deadline still fills the cache", () => {
  it("writes the rows the healthy path would have written, through the write it was given", async () => {
    let release!: (v: any) => void;
    const inFlight = new Promise((resolve) => { release = resolve; });
    const write = vi.fn(async () => true);
    const waited: Promise<unknown>[] = [];

    const settled = scheduleLatePoolCacheWrite({ inFlight, write, waitUntil: (p) => waited.push(p) });
    // The response has gone out; the read is still in flight and nothing has been written yet.
    expect(write).not.toHaveBeenCalled();
    expect(waited).toHaveLength(1);

    release({ data: rows, error: null });

    await expect(settled).resolves.toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(rows);
  });

  it("writes nothing from a read that errored, answered empty, or answered with no row list", async () => {
    for (const result of [{ data: null, error: { message: "boom" } }, { data: [], error: null }, { data: null, error: null }, null]) {
      const write = vi.fn(async () => true);
      const settled = scheduleLatePoolCacheWrite({ inFlight: Promise.resolve(result), write, waitUntil: () => {} });
      await expect(settled).resolves.toBe(false);
      expect(write, `a read that returned ${JSON.stringify(result)} wrote an entry`).not.toHaveBeenCalled();
    }
  });

  it("swallows a rejected read and a failing write, and never rejects itself", async () => {
    const write = vi.fn(async () => { throw new Error("cache unavailable"); });
    await expect(scheduleLatePoolCacheWrite({ inFlight: Promise.resolve({ data: rows, error: null }), write, waitUntil: () => {} }))
      .resolves.toBe(false);
    await expect(scheduleLatePoolCacheWrite({ inFlight: Promise.reject(new Error("read failed")), write, waitUntil: () => {} }))
      .resolves.toBe(false);
    // A waitUntil that throws is the runtime refusing the promise, not a reason to fail the request.
    await expect(scheduleLatePoolCacheWrite({ inFlight: Promise.resolve({ data: rows, error: null }), write: async () => true, waitUntil: () => { throw new Error("no ctx"); } }))
      .resolves.toBe(true);
  });

  // The counters that make the bad-window question answerable in production (30 Dec 2026). `schedules` and
  // `distinctReads` are test-only by design; `landed` and `failed` are read in production by the route's log line, so
  // what is pinned here is that they move WITHOUT an env gate - a counter that only moves under test cannot answer a
  // question about the live cache, which is the mistake this cell exists to stop someone repeating.
  it("counts a settled late write as landed or failed, with no env gate in the way", async () => {
    const landedBefore = lateWriteStats.landed;
    const failedBefore = lateWriteStats.failed;

    await expect(scheduleLatePoolCacheWrite({ inFlight: Promise.resolve({ data: rows, error: null }), write: async () => true, waitUntil: () => {} })).resolves.toBe(true);
    expect(lateWriteStats.landed - landedBefore, "a write that landed did not move the landed counter").toBe(1);
    expect(lateWriteStats.failed - failedBefore, "a write that landed moved the failed counter").toBe(0);

    // An errored read, an empty read and a throwing write are three different ways to fail, and all three are the same
    // fact about the cache: the key stayed as cold as it was.
    await scheduleLatePoolCacheWrite({ inFlight: Promise.resolve({ data: null, error: { message: "boom" } }), write: async () => true, waitUntil: () => {} });
    await scheduleLatePoolCacheWrite({ inFlight: Promise.resolve({ data: [], error: null }), write: async () => true, waitUntil: () => {} });
    await scheduleLatePoolCacheWrite({ inFlight: Promise.resolve({ data: rows, error: null }), write: async () => { throw new Error("cache unavailable"); }, waitUntil: () => {} });
    expect(lateWriteStats.failed - failedBefore, "three failing late writes did not move the failed counter three times").toBe(3);
    expect(lateWriteStats.landed - landedBefore, "a failing late write moved the landed counter").toBe(1);
  });

  it("does nothing when there is no read to wait for", async () => {
    const write = vi.fn(async () => true);
    await expect(scheduleLatePoolCacheWrite({ inFlight: null, write, waitUntil: () => {} })).resolves.toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});
