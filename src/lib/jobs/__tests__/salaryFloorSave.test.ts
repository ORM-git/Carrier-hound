import { describe, expect, it } from "vitest";
import { salaryFloorSavePatch } from "@/lib/jobs/salaryFloorSave";

const PREFS = {
  roles: ["Backend Engineer"],
  locations: ["India"],
  categories: ["engineering"],
  experienceLevel: "senior",
  employmentTypes: ["full-time"],
  minSalary: 800000,
  salaryCurrency: "INR",
} as any;

/**
 * Owner, 20 Dec 2026 (via main): the floor set on the jobs screen is saved so a reload remembers it. The cell that
 * matters most is the second one - `saveUserPreferences` is a full-row upsert, so a patch that does not carry the
 * loaded row erases the reader's roles, locations and everything else.
 */
describe("saving the salary floor from the jobs screen", () => {
  it("returns the new floor with every other saved preference intact", () => {
    const next = salaryFloorSavePatch(PREFS, "1200000", "INR");
    expect(next).not.toBeNull();
    expect(next!.minSalary).toBe(1200000);
    expect(next!.roles).toEqual(["Backend Engineer"]);
    expect(next!.locations).toEqual(["India"]);
    expect(next!.categories).toEqual(["engineering"]);
    expect(next!.experienceLevel).toBe("senior");
    expect(next!.employmentTypes).toEqual(["full-time"]);
  });

  it("saves nothing when the floor is unchanged, so a restore never writes", () => {
    expect(salaryFloorSavePatch(PREFS, "800000", "INR")).toBeNull();
  });

  it("saves nothing for a half-typed or empty-and-unchanged value", () => {
    expect(salaryFloorSavePatch(PREFS, "12e", "INR")).toBeNull();
    expect(salaryFloorSavePatch(null, "1200000", "INR")).toBeNull();
  });
});
