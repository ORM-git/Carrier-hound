/**
 * A source's shard must be a function of the source, not of where it happens to sit in this run's list.
 *
 * The cut was `idx % TOTAL_SHARDS === SHARD_INDEX` over the list AFTER `buildRunOrder`, so two things that have
 * nothing to do with the source decided its shard: the rotation phase (a function of the run number, different every
 * fire) and any config edit above it (which shifts every index below). Measured on 20 Dec: twelve full shard runs wrote
 * 14,716 source keys but covered only 10,931 distinct sources - about 3,800 writes in one cycle were a source another
 * shard had already written, and the sources displaced the other way were visited by nobody.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { shardForSourceId } from "@/lib/ingestion/sourceRotation";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `ashby-board-${i}`);
const assign = (list: string[], shards: number) => new Map(list.map((id) => [id, shardForSourceId(id, shards)]));

describe("shard assignment is a function of the source id", () => {
  it("does not move a source when a config row is inserted above it", () => {
    const list = ids(200);
    const before = assign(list, 12);
    // A row inserted at the top: every position below it shifts by one.
    const after = assign(["brand-new-board", ...list], 12);
    for (const id of list) expect(after.get(id)).toBe(before.get(id));
  });

  it("does not move a source when the run order rotates", () => {
    // The rotation phase re-orders the list every fire; a positional cut would re-deal the whole catalogue here.
    const list = ids(500);
    const before = assign(list, 12);
    const rotated = [...list.slice(313), ...list.slice(0, 313)];
    const after = assign(rotated, 12);
    for (const id of list) expect(after.get(id)).toBe(before.get(id));
  });

  it("spreads a real-sized catalogue evenly enough to fill twelve shards", () => {
    const list = ids(20_737);
    const counts = new Array(12).fill(0);
    for (const id of list) counts[shardForSourceId(id, 12)] += 1;
    const even = list.length / 12;
    for (const [shard, n] of counts.entries()) {
      expect(n, `shard ${shard} holds ${n} of an even ${Math.round(even)}`).toBeGreaterThan(even * 0.9);
      expect(n, `shard ${shard} holds ${n} of an even ${Math.round(even)}`).toBeLessThan(even * 1.1);
    }
  });

  it("covers every source exactly once across the twelve shards", () => {
    const list = ids(5_000);
    const seen = new Map<number, number>();
    for (const id of list) {
      const shard = shardForSourceId(id, 12);
      seen.set(shard, (seen.get(shard) ?? 0) + 1);
    }
    expect(Array.from(seen.values()).reduce((a, b) => a + b, 0)).toBe(list.length); // no id counted twice or lost
    expect(seen.size).toBe(12); // and every shard has work
  });

  it("handles the degenerate counts without throwing", () => {
    expect(shardForSourceId("any", 1)).toBe(0);
    expect(shardForSourceId("any", 0)).toBe(0);
    expect(shardForSourceId("", 12)).toBeGreaterThanOrEqual(0);
  });

  it("is what the ingest script partitions with", () => {
    // The behaviour above only matters if the run uses it: a positional cut that passes these cells and is not wired
    // in would be the same failure as the guard that pinned a file path instead of the wiring.
    const ingest = readFileSync(path.join(process.cwd(), "scripts", "ingest.ts"), "utf8");
    expect(ingest).toContain("shardForSourceId(source.id, totalShards)");
    expect(ingest).not.toContain("idx % TOTAL_SHARDS === SHARD_INDEX");
  });
});
