import { describe, expect, it } from "vitest";
import { clearedDateWindowPatch } from "@/lib/jobs/dateWindowSave";

const PREFS = {
  roles: ["Backend Engineer"],
  locations: ["India"],
  minSalary: 1200000,
  salaryCurrency: "INR",
  datePosted: "7d",
} as any;

/**
 * Owner, 20 Dec 2026 (via main): the date-posted bar wins, so "Any time" clears the saved window that the feed applies
 * server-side. The second cell is the one that protects the reader's other saved preferences from the full-row upsert.
 */
describe("clearing the saved date window from the bar", () => {
  it("clears the stored window and keeps every other saved preference", () => {
    for (const tapped of ["", "all", "Any time", "any"]) {
      const next = clearedDateWindowPatch(PREFS, tapped);
      expect(next, tapped).not.toBeNull();
      expect(next!.datePosted, tapped).toBeNull();
      expect(next!.roles).toEqual(["Backend Engineer"]);
      expect(next!.locations).toEqual(["India"]);
      expect(next!.minSalary).toBe(1200000);
    }
  });

  it("saves nothing when the reader picks a window rather than clearing it", () => {
    expect(clearedDateWindowPatch(PREFS, "24h")).toBeNull();
    expect(clearedDateWindowPatch(PREFS, "7d")).toBeNull();
  });

  it("saves nothing when no window is stored, or there is no preferences row", () => {
    expect(clearedDateWindowPatch({ ...PREFS, datePosted: null }, "Any time")).toBeNull();
    expect(clearedDateWindowPatch(null, "Any time")).toBeNull();
  });
});
