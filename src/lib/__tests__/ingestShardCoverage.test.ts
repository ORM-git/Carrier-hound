import { describe, expect, it } from "vitest";
import {
  effectiveRunJobCap,
  resumeIndexForSlice,
  pickShardCursor,
  JOBS_PER_SOURCE_MEASURED,
  SLOW_DAY_HEADROOM,
} from "../../../scripts/ingest";

/**
 * Coverage across runs (12 Dec 2026).
 *
 * The slice a fire walks comes from a fixed config file, so a cap that cuts the work list costs the tail in every
 * future cycle, not once. Measured on four shards under the 15,000 cap: 4,269 sources left, 4,057 of them holding
 * live jobs, 143,243 active jobs never re-fetched. These are the numbers that keep that from happening silently.
 */
describe("effectiveRunJobCap", () => {
  it("raises a cap that cannot cover the shard, from the measured jobs per source", () => {
    // 1,669 sources is a real shard: 33.1 jobs per source is 55,244, and 1.2 headroom takes it to 66,293.
    expect(effectiveRunJobCap(15000, 1669)).toBe(Math.ceil(1669 * JOBS_PER_SOURCE_MEASURED * SLOW_DAY_HEADROOM));
    expect(effectiveRunJobCap(15000, 1669)).toBe(66293);
  });

  it("keeps a cap that is already large enough, and keeps it exactly", () => {
    expect(effectiveRunJobCap(80000, 1669)).toBe(80000);
    expect(effectiveRunJobCap(15000, 100)).toBe(15000); // 3,972 needed, so 15,000 still wins
  });

  it("changes nothing when there is no slice to cover", () => {
    expect(effectiveRunJobCap(15000, null)).toBe(15000);
    expect(effectiveRunJobCap(15000, 0)).toBe(15000);
    expect(effectiveRunJobCap(15000, undefined)).toBe(15000);
  });
});

describe("resumeIndexForSlice", () => {
  const slice = ["a", "b", "c", "d", "e"];

  it("resumes after the last source actually attempted", () => {
    expect(resumeIndexForSlice(slice, ["a", "b", "c"])).toBe(3);
  });

  it("resumes after the last attempted source even when the run skipped one in the middle", () => {
    // A paused source is dropped from the list; the cursor must still point past everything already covered.
    expect(resumeIndexForSlice(slice, ["a", "c"])).toBe(3);
  });

  it("returns 0 when nothing was attempted, and stays in range when the whole slice was", () => {
    expect(resumeIndexForSlice(slice, [])).toBe(0);
    expect(resumeIndexForSlice(slice, slice)).toBe(5);
  });
});

describe("pickShardCursor", () => {
  const row = (finished_at: string, shard_id: number, next_index: number, slice_size = 1669) => ({
    finished_at,
    per_source_counts: { coverage: { shard_id, shard_progress: { next_index, slice_size } } },
  });

  it("takes the newest progress for this shard only", () => {
    const rows = [row("2026-12-12T10:00:00Z", 5, 680), row("2026-12-12T08:00:00Z", 4, 900), row("2026-12-11T10:00:00Z", 5, 1200)];
    expect(pickShardCursor(rows, 5)).toEqual({ nextIndex: 680, sliceSize: 1669, from: "2026-12-12T10:00:00Z" });
  });

  it("starts at the top when there is no progress for this shard, or no shard", () => {
    expect(pickShardCursor([row("2026-12-12T10:00:00Z", 4, 900)], 5)).toEqual({ nextIndex: 0, sliceSize: null, from: null });
    expect(pickShardCursor([], 5)).toEqual({ nextIndex: 0, sliceSize: null, from: null });
    expect(pickShardCursor([row("2026-12-12T10:00:00Z", 5, 680)], null)).toEqual({ nextIndex: 0, sliceSize: null, from: null });
  });

  it("starts at the top rather than trusting a corrupt cursor", () => {
    const rows = [{ finished_at: "2026-12-12T10:00:00Z", per_source_counts: { coverage: { shard_id: 5, shard_progress: { next_index: "nonsense", slice_size: -1 } } } }];
    expect(pickShardCursor(rows, 5)).toEqual({ nextIndex: 0, sliceSize: null, from: "2026-12-12T10:00:00Z" });
    expect(pickShardCursor([{ finished_at: "x", per_source_counts: null }], 5)).toEqual({ nextIndex: 0, sliceSize: null, from: null });
  });
});
