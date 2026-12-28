import { describe, expect, it } from "vitest";
import { buildRunCoverage } from "../sourceHealth";

/**
 * A cycle is twelve fires, and the row has to say so.
 *
 * Owner, 14 Dec: the shard-8 fire and the shard-9 fire that followed it each reported `shards_remaining: 11`, because
 * the cycle id is built as `<run_id>-1` and every fire therefore believed it was the first of a brand new cycle. The
 * rotation was correct; the counter could not see across fires, so the completion estimate was per-fire arithmetic
 * that never advanced.
 *
 * The rule: a fire continues the previous fire's cycle when it covers a shard that cycle has not covered yet, and
 * starts a new cycle otherwise.
 */
const fire = (shard: number, previousCycle: any = null, cycleId = `run-${shard}-1`, shardComplete = true) =>
  buildRunCoverage({
    cycleId,
    shardId: shard,
    totalShards: 12,
    isScheduledRun: true,
    coveredShards: [shard],
    shardStartedAt: "2026-12-14T17:18:45.826Z",
    shardComplete,
    previousCycle,
  });

/** What a built row hands the next fire. The counter is built from `completed_shards`, so that is what carries. */
const progressOf = (coverage: any) => ({
  cycleId: String(coverage.cycle_id),
  attempted: coverage.covered_shards ?? [],
  completed: coverage.completed_shards ?? [],
});

describe("shard_source: which path chose the shard", () => {
  /**
   * Owner, 26 Dec: two fires on 25 Dec took shards the carry rule cannot explain - 05:22Z took shard 5 while shard 6
   * was 36 hours older and inside the window, and 03:40Z took 0 - and nothing in the row said whether a dispatch
   * named it or the carry failed and the rotation decided. The field is written when the caller knows the path and
   * left null when it does not, so a reader can tell "carry chose this" from "nobody recorded why".
   */
  it("records the path when the fire reports one", () => {
    const cov = buildRunCoverage({
      cycleId: "run-1-1",
      shardId: 1,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [1],
      shardSource: "carry",
      shardStartedAt: "2026-12-26T00:00:00.000Z",
    });
    expect(cov.shard_source).toBe("carry");
  });

  it("stays null when the fire does not say, rather than guessing a path", () => {
    const cov = buildRunCoverage({
      cycleId: "run-1-1",
      shardId: 1,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [1],
      shardStartedAt: "2026-12-26T00:00:00.000Z",
    });
    expect(cov.shard_source).toBeNull();
  });

  it("carries the path onto a full-run row too", () => {
    const cov = buildRunCoverage({
      cycleId: "run-2-1",
      shardId: null,
      totalShards: null,
      isScheduledRun: true,
      shardSource: "dispatch",
      shardStartedAt: "2026-12-26T00:00:00.000Z",
    });
    expect(cov.shard_source).toBe("dispatch");
    expect(cov.shards_remaining).toBe(0);
  });
});

describe("the twelve-shard cycle counter", () => {
  it("reports 11 remaining on the first fire of a cycle", () => {
    const first = fire(8);
    expect(first.cycle_id).toBe("run-8-1");
    expect(first.covered_shards).toEqual([8]);
    expect(first.shards_remaining).toBe(11);
  });

  it("reports 10 remaining on the next fire, and keeps the same cycle", () => {
    const first = fire(8);
    const second = fire(9, progressOf(first));
    expect(second.cycle_id).toBe("run-8-1");
    expect(second.covered_shards).toEqual([8, 9]);
    expect(second.shards_remaining).toBe(10);
  });

  it("counts a shard the cycle has already covered as a new cycle, not a repeat", () => {
    const first = fire(8);
    const again = fire(8, progressOf(first));
    expect(again.cycle_id).toBe("run-8-1");
    expect(again.covered_shards).toEqual([8]);
    expect(again.shards_remaining).toBe(11);
  });

  it("starts a new cycle when the previous one had covered every shard", () => {
    const all = Array.from({ length: 12 }, (_, i) => i);
    const full = { cycleId: "run-0-1", attempted: all, completed: all };
    const next = fire(0, full);
    expect(next.cycle_id).toBe("run-0-1");
    expect(next.covered_shards).toEqual([0]);
    expect(next.shards_remaining).toBe(11);
  });

  it("does not advance on a fire that set out to cover a shard and stopped on the deadline", () => {
    // Owner, 28 Dec 2026: every fire on 27 Dec ended at the deadline at 101.5-104.9 minutes, so no shard finished its
    // slice. The counter counted what each fire DECLARED, so it advanced on all of them and reached "0 remaining" on a
    // cycle in which nothing had been covered. A declaration is not coverage.
    const first = fire(8);
    const stopped = fire(9, progressOf(first), "run-8-1", false);
    expect(stopped.cycle_id).toBe("run-8-1");
    // Still declared, because the health gate judges the cycle's expected shards against what its fires set out to do.
    expect(stopped.covered_shards).toEqual([8, 9]);
    // Still one finished shard, and eleven to go.
    expect(stopped.completed_shards).toEqual([8]);
    expect(stopped.shards_remaining).toBe(11);
  });

  it("keeps the cycle's own expected_shards as this fire's claim, so the gate still judges the fire", () => {
    const first = fire(8);
    const second = fire(9, progressOf(first));
    expect(second.expected_shards).toBe(1);
    expect(second.total_shards_in_cycle).toBe(12);
  });
});
