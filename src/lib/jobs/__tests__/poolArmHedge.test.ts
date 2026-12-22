/**
 * The arm hedge's own contract (22 Dec), tested where it lives.
 *
 * These are the three facts the route-level cell could not express - the harness can hang a read or fail it, but it cannot
 * make ONE pool read slow without a new seam the whole suite would carry. The hedge is a plain function over promises, so
 * the facts are provable here directly.
 */
import { describe, expect, it, vi } from "vitest";
import { hedgePoolArms } from "@/lib/jobs/poolArmHedge";

const never = <T,>() => new Promise<T>(() => {});
const after = <T,>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const merge = (rows: any[]) => rows;

describe("the arm hedge (22 Dec)", () => {
  it("resolves with the fast arm's rows and MARKS the pool partial", async () => {
    // The live shape: one arm answers, the other runs past the cap. The page must be built from what arrived - and the answer
    // must say it was built from one arm, because a thin pool that reads as a complete one is the failure mode that matters.
    const onHedge = vi.fn();
    const result = await hedgePoolArms({
      primary: never(),
      readFastArm: () => after(10, { data: [{ id: "remote-1" }], error: null }),
      merge,
      delayMs: 50,
      onHedge,
    });
    expect(result.data).toEqual([{ id: "remote-1" }]);
    // If the marking is ever removed this goes red: an unmarked hedged answer is the thing this cell exists to forbid.
    expect(result.armsPartial).toBe(true);
    expect(onHedge).toHaveBeenCalledWith(1);
  }, 2000);

  it("a merge that throws leaves the primary to answer, so a broken hedge never fails the request", async () => {
    const result = await hedgePoolArms({
      primary: new Promise((resolve) => setTimeout(() => resolve({ data: [{ id: "primary" }], error: null }), 40)),
      readFastArm: async () => ({ data: [{ id: "hedged" }], error: null }),
      merge: () => {
        throw new TypeError("(arm || []) is not iterable");
      },
      delayMs: 1,
    });
    expect(result.data).toEqual([{ id: "primary" }]);
    expect(result.armsPartial).toBeUndefined();
  });

  it("does not resolve at all when neither arm has rows, so the caller's ladder decides", async () => {
    // The negative, and the cell a careless hedge fails: resolving with an empty pool here turns a slow read into a fast
    // "no jobs match you" - a false statement about the corpus, and worse than the 503 it replaced.
    const settled = await Promise.race([
      hedgePoolArms({ primary: never(), readFastArm: () => after(5, { data: [], error: null }), merge, delayMs: 20 }).then(() => "hedged"),
      after(150, "still-pending"),
    ]);
    expect(settled).toBe("still-pending");
  }, 2000);

  it("never issues the hedged read when the primary answers first, so a healthy pool stays at its two reads", async () => {
    // Rule 1: the hedge is not a third read on a healthy path. The read function is a spy, so "it did not happen" is asserted
    // rather than assumed from timing.
    const readFastArm = vi.fn(() => after(5, { data: [{ id: "should-not-be-read" }], error: null }));
    const result = await hedgePoolArms({
      primary: after(10, { data: [{ id: "country-1" }, { id: "remote-1" }], error: null }),
      readFastArm,
      merge,
      delayMs: 100,
    });
    expect(result.data).toEqual([{ id: "country-1" }, { id: "remote-1" }]);
    expect(result.armsPartial).toBeUndefined();
    await after(120, null);
    expect(readFastArm, "the hedged read must not run when the primary answered").not.toHaveBeenCalled();
  }, 2000);
});
