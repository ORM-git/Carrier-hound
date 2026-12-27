/**
 * The arm hedge's own contract (22 Dec, arm choice 23 Dec).
 *
 * These are the facts the route-level cell could not express - the harness can hang a read or fail it, but it cannot make
 * ONE pool read slow without a new seam the whole suite would carry. The hedge is a plain function over promises, so the
 * facts are provable here directly.
 *
 * The 23 Dec change is in the middle of them: the hedge used to name its winner (`readFastArm: () => readArm("remote")`),
 * which in a colo where the remote arm is the slow one made it wait the delay, issue a SECOND remote read, and serve that
 * arm's rows alone - no faster than the merge it replaced and narrower than it. It now takes whichever arm answers first
 * once the delay expires, and issues no read of its own.
 */
import { describe, expect, it, vi } from "vitest";
import { hedgePoolArms } from "@/lib/jobs/poolArmHedge";

const never = <T,>() => new Promise<T>(() => {});
const after = <T,>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const merge = (rows: any[]) => rows;

describe("the arm hedge (22 Dec)", () => {
  it("resolves with the arm that answers first after the delay, and MARKS the pool partial", async () => {
    const onHedge = vi.fn();
    const result = await hedgePoolArms({
      primary: never(),
      arms: [after(10, { data: [{ id: "country-1" }], error: null }), after(5000, { data: [{ id: "remote-1" }], error: null })],
      merge,
      delayMs: 50,
      onHedge,
    });
    expect(result.data).toEqual([{ id: "country-1" }]);
    // If the marking is ever removed this goes red: an unmarked hedged answer is the thing this cell exists to forbid.
    expect(result.armsPartial).toBe(true);
    expect(onHedge).toHaveBeenCalledWith(1, 0);
  }, 2000);

  it("takes the remote arm when THAT is the one that answers first (the case the fixed arm got wrong)", async () => {
    // The old code named remote as the winner: in a colo where remote was the slow arm it waited for it and dropped a
    // country answer already in hand. The arm that answers first wins, whichever it is.
    const onHedge = vi.fn();
    const result = await hedgePoolArms({
      primary: never(),
      arms: [after(5000, { data: [{ id: "country-1" }], error: null }), after(10, { data: [{ id: "remote-1" }], error: null })],
      merge,
      delayMs: 50,
      onHedge,
    });
    expect(result.data).toEqual([{ id: "remote-1" }]);
    expect(result.armsPartial).toBe(true);
    expect(onHedge).toHaveBeenCalledWith(1, 1);
  }, 2000);

  it("issues no read of its own: the arms are the ones the pool was already making", async () => {
    // The duplicate read is the other half of the old defect - a fresh remote read at the delay, while one was in flight.
    // Counted, not assumed: each arm is a spy and each is called exactly once by the caller before the hedge runs.
    const country = vi.fn(() => after(10, { data: [{ id: "country-1" }], error: null }));
    const remote = vi.fn(() => after(5000, { data: [{ id: "remote-1" }], error: null }));
    const result = await hedgePoolArms({
      primary: never(),
      arms: [country(), remote()],
      merge,
      delayMs: 30,
    });
    expect(result.armsPartial).toBe(true);
    expect(country).toHaveBeenCalledTimes(1);
    expect(remote, "the hedge must not re-read an arm that is already in flight").toHaveBeenCalledTimes(1);
  }, 2000);

  it("does not let an arm with no rows decide the race: the other arm's rows are used", async () => {
    const onHedge = vi.fn();
    const result = await hedgePoolArms({
      primary: never(),
      arms: [after(10, { data: [], error: null }), after(40, { data: [{ id: "remote-1" }], error: null })],
      merge,
      delayMs: 20,
      onHedge,
    });
    expect(result.data).toEqual([{ id: "remote-1" }]);
    expect(onHedge).toHaveBeenCalledWith(1, 1);
  }, 2000);

  it("a merge that throws leaves the primary to answer, so a broken hedge never fails the request", async () => {
    const result = await hedgePoolArms({
      primary: new Promise((resolve) => setTimeout(() => resolve({ data: [{ id: "primary" }], error: null }), 40)),
      arms: [Promise.resolve({ data: [{ id: "hedged" }], error: null })],
      merge: () => {
        throw new TypeError("(arm || []) is not iterable");
      },
      delayMs: 1,
    });
    expect(result.data).toEqual([{ id: "primary" }]);
    expect(result.armsPartial).toBeUndefined();
  });

  it("does not resolve at all when no arm has rows, so the caller's ladder decides", async () => {
    // The negative, and the cell a careless hedge fails: resolving with an empty pool here turns a slow read into a fast
    // "no jobs match you" - a false statement about the corpus, and worse than the 503 it replaced.
    const settled = await Promise.race([
      hedgePoolArms({ primary: never(), arms: [after(5, { data: [], error: null }), after(10, { data: [], error: null })], merge, delayMs: 20 }).then(() => "hedged"),
      after(150, "still-pending"),
    ]);
    expect(settled).toBe("still-pending");
  }, 2000);

  it("never issues a hedged answer when the primary answers first, so a healthy pool stays at its two reads", async () => {
    const onHedge = vi.fn();
    const result = await hedgePoolArms({
      primary: after(10, { data: [{ id: "country-1" }, { id: "remote-1" }], error: null }),
      arms: [after(5, { data: [{ id: "should-not-decide" }], error: null })],
      merge,
      delayMs: 100,
      onHedge,
    });
    expect(result.data).toEqual([{ id: "country-1" }, { id: "remote-1" }]);
    expect(result.armsPartial).toBeUndefined();
    await after(120, null);
    expect(onHedge, "the hedge must not decide when the primary answered").not.toHaveBeenCalled();
  }, 2000);
});
