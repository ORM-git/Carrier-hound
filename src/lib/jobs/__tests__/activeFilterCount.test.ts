// One definition of the applied-filter count, so the toolbar badge and the drawer header cannot disagree.
//
// Audit, 13 Dec: the All Filters button read 1 while the drawer header read 2 for the same state. The toolbar
// counted explicit filters; the drawer counted the values its controls were seeded with, which include the saved
// country the feed is applying. Two counts of one state is the defect.
import { describe, expect, it } from "vitest";
import { activeFilterGroupCount } from "@/lib/jobs/activeFilterCount";

describe("activeFilterGroupCount", () => {
  it("counts nothing for an empty state", () => {
    expect(activeFilterGroupCount({})).toBe(0);
  });

  it("counts a saved country the drawer seeds and the toolbar used to miss", () => {
    const values = { countryCode: "IN", category: "design" };
    expect(activeFilterGroupCount(values)).toBe(2);
  });

  it("counts one group once, however many values it holds", () => {
    expect(activeFilterGroupCount({ level: "senior,lead", jobType: "full-time,internship" })).toBe(2);
  });

  it("ignores the 'all' and 'Any time' placeholders", () => {
    expect(activeFilterGroupCount({ datePosted: "Any time", experience: "all", jobType: "all" })).toBe(0);
  });

  it("counts required years only where the control exists and is away from inherit", () => {
    expect(activeFilterGroupCount({ requiredYears: { mode: "range" } }, { yearsOn: true })).toBe(1);
    expect(activeFilterGroupCount({ requiredYears: { mode: "range" } }, { yearsOn: false })).toBe(0);
    expect(activeFilterGroupCount({ requiredYears: { mode: "inherit" } }, { yearsOn: true })).toBe(0);
  });
});
