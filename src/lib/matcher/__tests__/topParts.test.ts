import { describe, expect, it } from "vitest";
import { topContributionParts } from "@/lib/matcher/topParts";

/**
 * Owner, 13 Dec, verbatim: "Score dikhaoo sabka dikhao ... sabka 6 ka 6 mat dikhaoo. only 3 dikhao overall jitna ata
 * he and baki 3 jisme jyada hoane". The panel names the three parts that contributed most to this row's number. A
 * part that contributed nothing is never one of the three.
 */
describe("the three parts that explain a score", () => {
  const part = (label: string, value: number | null | undefined) => ({ label, value });

  it("names the three highest contributors, in contribution order", () => {
    const parts = [part("Role", 40), part("Location", 5), part("Level", 20), part("Job type", 10), part("Recency", 5)];
    expect(topContributionParts(parts).map((p) => p.label)).toEqual(["Role", "Level", "Job type"]);
  });

  it("never spends a slot on a part that contributed nothing", () => {
    const parts = [part("Role", 0), part("Location", 0), part("Level", 20), part("Job type", 0), part("Recency", 0)];
    expect(topContributionParts(parts).map((p) => p.label)).toEqual(["Level"]);
  });

  it("treats an unmeasured part as no contribution, not as a zero worth showing", () => {
    const parts = [part("Role", 10), part("Level", null), part("Job type", undefined), part("Recency", 3)];
    expect(topContributionParts(parts).map((p) => p.label)).toEqual(["Role", "Recency"]);
  });

  it("keeps the breakdown's own order when contributions tie", () => {
    const parts = [part("Role", 5), part("Location", 5), part("Level", 5), part("Job type", 5)];
    expect(topContributionParts(parts).map((p) => p.label)).toEqual(["Role", "Location", "Level"]);
  });

  it("returns nothing when every part is zero, so the caller keeps the basis sentence", () => {
    expect(topContributionParts([part("Role", 0), part("Location", 0), part("Level", 0)])).toEqual([]);
  });

  it("shows fewer than three when fewer than three contributed", () => {
    expect(topContributionParts([part("Role", 30), part("Level", 0), part("Recency", 5)]).map((p) => p.label))
      .toEqual(["Role", "Recency"]);
  });
});
