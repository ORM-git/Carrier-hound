import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { resolveShard, shardForRun } from "../../../scripts/ingest-shard-rotation.mjs";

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

/**
 * The dispatch input exists so a lost shard can be recovered without waiting for the rotation. The rule it must obey
 * is narrow: empty means the rotation, byte for byte as a scheduled fire; a value means that value; nonsense fails
 * loudly. A silent fall-through would cover a shard nobody asked for and leave the requested one unfetched.
 */
describe("a dispatch that asks for one shard", () => {
  it("leaves every scheduled fire on the rotation", () => {
    for (const run of [345, 346, 347, 1000, 7001]) {
      expect(resolveShard("", run, 12)).toBe(shardForRun(run, 12));
      expect(resolveShard(undefined, run, 12)).toBe(shardForRun(run, 12));
      expect(resolveShard(null, run, 12)).toBe(shardForRun(run, 12));
    }
  });

  it("uses the requested shard whatever the run number is", () => {
    for (const run of [345, 346, 347]) expect(resolveShard("9", run, 12)).toBe(9);
    expect(resolveShard(0, 347, 12)).toBe(0);
    expect(resolveShard(" 11 ", 347, 12)).toBe(11);
  });

  it("fails loudly on anything that is not a shard in range", () => {
    for (const bad of ["12", "-1", "9.5", "abc", "9x", "1 1"]) {
      expect(() => resolveShard(bad, 347, 12)).toThrow(/shard must be/);
    }
    expect(() => resolveShard("9", 347, 0)).toThrow();
  });

  it("prints the requested shard when run as the workflow runs it", () => {
    const script = path.resolve(__dirname, "../../../scripts/ingest-shard-rotation.mjs");
    expect(execFileSync(process.execPath, [script, "347", "12", "9"], { encoding: "utf8" })).toBe("9");
    expect(execFileSync(process.execPath, [script, "347", "12", ""], { encoding: "utf8" })).toBe("11");
    expect(() => execFileSync(process.execPath, [script, "347", "12", "12"], { encoding: "utf8", stdio: "pipe" })).toThrow();
  });
});
