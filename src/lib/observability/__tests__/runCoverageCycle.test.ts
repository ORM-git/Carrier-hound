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
const fire = (shard: number, previousCoverage: any = null, cycleId = `run-${shard}-1`) =>
  buildRunCoverage({
    cycleId,
    shardId: shard,
    totalShards: 12,
    isScheduledRun: true,
    coveredShards: [shard],
    shardStartedAt: "2026-12-14T17:18:45.826Z",
    previousCoverage,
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
    const second = fire(9, first);
    expect(second.cycle_id).toBe("run-8-1");
    expect(second.covered_shards).toEqual([8, 9]);
    expect(second.shards_remaining).toBe(10);
  });

  it("counts a shard the cycle has already covered as a new cycle, not a repeat", () => {
    const first = fire(8);
    const again = fire(8, first);
    expect(again.cycle_id).toBe("run-8-1");
    expect(again.covered_shards).toEqual([8]);
    expect(again.shards_remaining).toBe(11);
  });

  it("starts a new cycle when the previous one had covered every shard", () => {
    const full = { ...fire(0), covered_shards: Array.from({ length: 12 }, (_, i) => i) };
    const next = fire(0, full);
    expect(next.cycle_id).toBe("run-0-1");
    expect(next.covered_shards).toEqual([0]);
    expect(next.shards_remaining).toBe(11);
  });

  it("keeps the cycle's own expected_shards as this fire's claim, so the gate still judges the fire", () => {
    const first = fire(8);
    const second = fire(9, first);
    expect(second.expected_shards).toBe(1);
    expect(second.total_shards_in_cycle).toBe(12);
  });
});
