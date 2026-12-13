import { describe, expect, it } from "vitest";
import { buildRunOrder, interleaveTiers, rotationPhase, rotationStep, ROTATION_CYCLES } from "@/lib/ingestion/sourceRotation";

const isAts = (s: { type: string }) => s.type !== "aggregator";
const src = (type: string, i: number) => ({ id: `${type}-${i}`, type });

function list(ats: number, agg: number) {
  return [...Array.from({ length: ats }, (_, i) => src("ats", i)), ...Array.from({ length: agg }, (_, i) => src("aggregator", i))];
}

describe("the run phase is reproducible from the run id alone", () => {
  it("uses the workflow run number, then the run id, then the hour", () => {
    expect(rotationPhase({ GITHUB_RUN_NUMBER: "156" })).toBe(156);
    expect(rotationPhase({ GITHUB_RUN_ID: "5512345" })).toBe(5512345);
    expect(rotationPhase({}, Date.UTC(2026, 11, 10, 8))).toBe(Math.floor(Date.UTC(2026, 11, 10, 8) / 3_600_000));
  });

  it("gives the same order for the same phase and a different one for the next run", () => {
    const sources = list(120, 24);
    const a = buildRunOrder(sources, { rotation: 7, shards: 12, isAts });
    const b = buildRunOrder(sources, { rotation: 7, shards: 12, isAts });
    const c = buildRunOrder(sources, { rotation: 8, shards: 12, isAts });
    expect(a).toEqual(b);
    expect(a[0]).not.toEqual(c[0]);
  });
});

describe("the interleave keeps ATS ahead", () => {
  it("never puts an aggregator before the first ATS board", () => {
    const out = buildRunOrder(list(120, 24), { rotation: 3, shards: 12, isAts });
    expect(out[0].type).toBe("ats");
  });

  it("keeps ATS at least four fifths of every contiguous prefix", () => {
    const out = buildRunOrder(list(120, 24), { rotation: 5, shards: 12, isAts });
    for (let len = 1; len <= out.length; len++) {
      const prefix = out.slice(0, len);
      const ats = prefix.filter((s) => s.type === "ats").length;
      expect(ats / len).toBeGreaterThanOrEqual(0.8);
    }
  });

  it("spreads aggregators instead of trailing them", () => {
    const out = interleaveTiers<number | string>([1, 2, 3, 4, 5, 6, 7, 8], ["a", "b"]);
    expect(out).toEqual([1, 2, 3, 4, "a", 5, 6, 7, 8, "b"]);
  });
});

describe("coverage is bounded, not hoped for", () => {
  const shards = 12;
  const CUT = 0.73; // what one shard gets through before the time cut

  /** One run: rotate, stride by shard, then take the 73 percent each shard reaches. */
  function runOnce(sources: ReturnType<typeof list>, rotation: number, rotate: boolean) {
    const ordered = rotate ? buildRunOrder(sources, { rotation, shards, isAts }) : sources;
    const out: string[] = [];
    for (let shard = 0; shard < shards; shard++) {
      const mine = ordered.filter((_, idx) => idx % shards === shard);
      for (const s of mine.slice(0, Math.floor(mine.length * CUT))) out.push(s.id);
    }
    return out;
  }

  it("reaches every ATS source within four runs", () => {
    const sources = list(4800, 96);
    const seen = new Set<string>();
    for (let run = 0; run < ROTATION_CYCLES; run++) for (const id of runOnce(sources, run, true)) seen.add(id);
    const ats = sources.filter((s) => s.type === "ats");
    expect(ats.every((s) => seen.has(s.id))).toBe(true);
  });

  it("without the rotation the same simulation starves a fixed slice forever", () => {
    const sources = list(4800, 96);
    const seen = new Set<string>();
    for (let run = 0; run < ROTATION_CYCLES; run++) for (const id of runOnce(sources, run, false)) seen.add(id);
    expect(sources.length - seen.size).toBeGreaterThan(1000);
  });

  it("reaches every aggregator within four runs", () => {
    const sources = list(4800, 96);
    const seen = new Set<string>();
    for (let run = 0; run < ROTATION_CYCLES; run++) for (const id of runOnce(sources, run, true)) seen.add(id);
    const agg = sources.filter((s) => s.type === "aggregator");
    expect(agg.every((s) => seen.has(s.id))).toBe(true);
  });

  it("the step is a quarter of a shard's share, rounded to a whole number of shards", () => {
    expect(rotationStep(4800, 12) % 12).toBe(0);
    expect(rotationStep(4800, 12)).toBe(100 * 12);
  });
});
