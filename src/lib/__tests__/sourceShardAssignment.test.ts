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
import { partitionSources, shardForSourceId } from "@/lib/ingestion/sourceRotation";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `ashby-board-${i}`);
const assign = (list: string[], shards: number) => new Map(list.map((id) => [id, shardForSourceId(id, shards)]));
/** Which of the twelve slices holds this source, found by running the real partition over the real list. */
const sliceOf = (list: { id: string }[], id: string): number => {
  for (let shard = 0; shard < 12; shard++) if (partitionSources(list, shard, 12).some((s) => s.id === id)) return shard;
  return -1;
};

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

  it("the real partition keeps a source's slice when a row is inserted above it", () => {
    // Driving the function the run calls, not a grep for it: this is the cell that reds when the cut goes positional
    // again, whatever the script's text looks like at the time.
    const list = ids(300);
    const before = new Map(list.map((id) => [id, sliceOf(list.map((x) => ({ id: x })), id)]));
    const inserted = [{ id: "brand-new-board" }, ...list.map((id) => ({ id }))];
    for (const id of list) expect(sliceOf(inserted, id)).toBe(before.get(id));
  });

  it("the real partition keeps a source's slice when the run order rotates", () => {
    const list = ids(400).map((id) => ({ id }));
    const rotated = [...list.slice(217), ...list.slice(0, 217)];
    for (const source of list) expect(sliceOf(rotated, source.id)).toBe(sliceOf(list, source.id));
  });

  it("the twelve slices are disjoint and together hold every source", () => {
    const list = ids(3_000).map((id) => ({ id }));
    const seen = new Set<string>();
    for (let shard = 0; shard < 12; shard++) {
      for (const source of partitionSources(list, shard, 12)) {
        expect(seen.has(source.id), `${source.id} appears in two shards`).toBe(false);
        seen.add(source.id);
      }
    }
    expect(seen.size).toBe(list.length);
  });

  it("leaves the list alone when there is one shard or the index is out of range", () => {
    const list = ids(50).map((id) => ({ id }));
    expect(partitionSources(list, 0, 1).length).toBe(50);
    expect(partitionSources(list, 12, 12).length).toBe(50);
    expect(partitionSources(list, -1, 12).length).toBe(50);
  });
});
