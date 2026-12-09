import { describe, it, expect } from "vitest";
import { cleanReason, loadPausedSources, partitionPaused, summarizeSources, validateAtsType } from "../sourceControls";

const client = (res: any) => ({ from: () => ({ select: () => ({ eq: () => Promise.resolve(res) }) }) });

describe("validateAtsType / cleanReason", () => {
  it("accepts simple lowercase types only", () => {
    expect(validateAtsType("greenhouse")).toBe("greenhouse");
    expect(validateAtsType("smart-recruiters_2")).toBe("smart-recruiters_2");
    for (const bad of ["", "Lever", "a b", "x;drop", "-a", "a".repeat(41), 5, null, undefined]) expect(validateAtsType(bad)).toBeUndefined();
  });
  it("trims, collapses whitespace, caps length", () => {
    expect(cleanReason("  API\n  down ")).toBe("API down");
    expect(cleanReason("   ")).toBeUndefined();
    expect(cleanReason("x".repeat(301))).toBeUndefined();
    expect(cleanReason(7)).toBeUndefined();
  });
});

describe("loadPausedSources (fail open)", () => {
  it("returns paused valid types", async () => {
    const s = await loadPausedSources(client({ data: [{ ats_type: "lever", paused: true }, { ats_type: "Bad Type", paused: true }, { ats_type: "ashby", paused: false }], error: null }));
    expect(Array.from(s)).toEqual(["lever"]);
  });
  it("returns nothing on error, missing client, or throw", async () => {
    expect((await loadPausedSources(client({ data: null, error: { message: "boom" } }))).size).toBe(0);
    expect((await loadPausedSources(null)).size).toBe(0);
    expect((await loadPausedSources({ from: () => { throw new Error("x"); } })).size).toBe(0);
  });
});

describe("partitionPaused", () => {
  const src = [{ type: "greenhouse", id: 1 }, { type: "Lever", id: 2 }, { type: "ashby", id: 3 }];
  it("skips paused types case-insensitively and keeps order", () => {
    const r = partitionPaused(src, new Set(["lever"]));
    expect(r.run.map((s) => s.id)).toEqual([1, 3]);
    expect(r.skipped.map((s) => s.id)).toEqual([2]);
  });
  it("is a no-op when nothing is paused", () => {
    const r = partitionPaused(src, new Set());
    expect(r.run).toBe(src);
    expect(r.skipped).toEqual([]);
  });
});

describe("summarizeSources", () => {
  it("groups boards and joins pause state, including paused types with no boards", () => {
    const out = summarizeSources(
      [
        { ats_type: "greenhouse", enabled: true, failure_count: 0, last_success_at: "2026-12-01T00:00:00Z", last_job_count: 10 },
        { ats_type: "greenhouse", enabled: false, failure_count: 3, last_success_at: "2026-12-05T00:00:00Z", last_job_count: 5 },
        { ats_type: "lever", enabled: true, failure_count: 1, last_success_at: null, last_job_count: null },
        { ats_type: null, enabled: true, failure_count: 0, last_success_at: null, last_job_count: 1 },
      ],
      [{ ats_type: "lever", paused: true, reason: "api down", updated_by: "u1", updated_at: "2026-12-09T00:00:00Z" }, { ats_type: "workable", paused: true, reason: null, updated_by: null, updated_at: null }],
    );
    expect(out.map((s) => s.atsType)).toEqual(["lever", "workable", "greenhouse"]);
    const gh = out.find((s) => s.atsType === "greenhouse")!;
    expect(gh).toMatchObject({ boards: 2, enabledBoards: 1, disabledBoards: 1, failingBoards: 1, lastJobCount: 15, lastSuccessAt: "2026-12-05T00:00:00Z", paused: false });
    expect(out.find((s) => s.atsType === "lever")).toMatchObject({ paused: true, reason: "api down", failingBoards: 1 });
    expect(out.find((s) => s.atsType === "workable")).toMatchObject({ boards: 0, paused: true });
  });
});
