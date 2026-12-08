import { describe, it, expect } from "vitest";
import { experienceBucket, isContradictoryLevelExperience } from "@/lib/jobs/contradictoryFilters";

describe("experienceBucket (same branch order as the search route)", () => {
  it.each([["3-5", "mid"], ["Mid", "mid"], ["1-3", "entry"], ["junior", "entry"], ["8+", "lead"], ["5-8", "lead"], ["senior", "senior"], ["all", null], ["", null], [undefined, null]])("%s", (v, want) => {
    expect(experienceBucket(v as string | undefined)).toBe(want);
  });
});
describe("isContradictoryLevelExperience", () => {
  it("level=senior with experience 3-5 can never match", () => { expect(isContradictoryLevelExperience("senior", "3-5")).toBe(true); });
  it("level lead / senior,lead with mid or entry experience", () => {
    expect(isContradictoryLevelExperience("lead", "mid")).toBe(true);
    expect(isContradictoryLevelExperience("senior,lead", "1-3")).toBe(true);
  });
  it("any compatible level keeps the normal query", () => {
    expect(isContradictoryLevelExperience("senior,mid", "3-5")).toBe(false);
    expect(isContradictoryLevelExperience("entry", "1-3")).toBe(false);
    expect(isContradictoryLevelExperience("mid", "3-5")).toBe(false);
    expect(isContradictoryLevelExperience("intern", "3-5")).toBe(false);
  });
  it("other experience buckets and no level or no experience are unchanged", () => {
    expect(isContradictoryLevelExperience("senior", "5-8")).toBe(false);
    expect(isContradictoryLevelExperience("senior", "senior")).toBe(false);
    expect(isContradictoryLevelExperience("entry", "8+")).toBe(false);
    expect(isContradictoryLevelExperience("", "3-5")).toBe(false);
    expect(isContradictoryLevelExperience("senior", "")).toBe(false);
    expect(isContradictoryLevelExperience("senior", "all")).toBe(false);
    expect(isContradictoryLevelExperience("nonsense", "3-5")).toBe(false);
  });
});
