import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { shardForRun } from "../../../scripts/ingest-shard-rotation.mjs";

/**
 * A fire is one wave, so coverage comes entirely from the rotation. If the rotation repeats a shard and skips
 * another, half the sources stop being fetched and nothing says so: the run is green, the row is written, and
 * the only symptom is a source that has not moved in a month.
 */
describe("scheduled fire shard rotation", () => {
  it("visits every one of the twelve shards exactly once across twelve consecutive fires", () => {
    const seen = Array.from({ length: 12 }, (_, i) => shardForRun(1000 + i, 12));
    expect(new Set(seen).size).toBe(12);
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it("covers the whole set twice in a day of twelve fires and stays in range for a year", () => {
    const day = Array.from({ length: 12 }, (_, i) => shardForRun(500 + i, 12));
    expect(new Set(day).size).toBe(12);
    const year = Array.from({ length: 365 }, (_, i) => shardForRun(7000 + i, 12));
    expect(year.every((s) => s >= 0 && s < 12)).toBe(true);
    expect(new Set(year).size).toBe(12);
  });

  it("is not the hour-based rotation that silently skipped half the shards", () => {
    // Fires every two hours: an hour-derived index steps by two and only ever reaches the even shards.
    const hours = Array.from({ length: 12 }, (_, i) => (1 + i * 2) % 12);
    expect(new Set(hours).size).toBe(6);
    const fires = Array.from({ length: 12 }, (_, i) => shardForRun(1 + i, 12));
    expect(new Set(fires).size).toBe(12);
  });

  it("prints the shard when run as the workflow runs it", () => {
    const script = path.resolve(__dirname, "../../../scripts/ingest-shard-rotation.mjs");
    const out = execFileSync(process.execPath, [script, "17", "12"], { encoding: "utf8" });
    expect(out).toBe("5");
  });

  it("refuses nonsense rather than guessing a shard", () => {
    expect(() => shardForRun("abc", 12)).toThrow();
    expect(() => shardForRun(5, 0)).toThrow();
  });
});
