// Main, 19 Dec 2026, on the seeding that makes the saved salary floor visible in its own control: removing the guard
// that lets the reader's own request win left every test green, because nothing measured the guard. This is that
// measurement, and writing it found that the guard was not working at all: it read `window.location.search` when the
// preferences read answered, by which time the page's URL-sync effect had rewritten the URL without the parameter. So
// the rule is stated here, against the request as it arrived, and the page reads its search once at first render.
import { describe, expect, it } from "vitest";
import { salaryFloorAfterSave, salaryFloorFromRequest, savedSalaryFloorSeed } from "@/lib/preferences/salaryFloorSeed";

describe("the saved salary floor is seeded only when the request named none", () => {
  it("does not seed over a floor the request named", () => {
    expect(savedSalaryFloorSeed("?salaryMin=250000", 800000)).toBe("");
  });

  it("reads every alias the page restores from, including the legacy salary one", () => {
    for (const search of ["?salaryMin=250000", "?minSalary=250000", "?salary_min=250000", "?salary=250000"]) {
      expect(salaryFloorFromRequest(search)).toBe("250000");
      expect(savedSalaryFloorSeed(search, 800000)).toBe("");
    }
  });

  it("seeds the saved floor when the request names none", () => {
    expect(savedSalaryFloorSeed("", 800000)).toBe("800000");
    expect(savedSalaryFloorSeed("?country=IN", 800000)).toBe("800000");
  });

  it("seeds nothing when there is no saved floor, or the request named zero", () => {
    expect(savedSalaryFloorSeed("", null)).toBe("");
    expect(savedSalaryFloorSeed("", 0)).toBe("");
    expect(savedSalaryFloorSeed("?salaryMin=0", 800000)).toBe("800000");
  });
});

describe("row 120: what the control holds when the saved row is read again", () => {
  it("leaves it alone when the saved floor did not change, so a clear that is still being saved is not undone", () => {
    expect(salaryFloorAfterSave("", 800000, 800000)).toBe("");
    expect(salaryFloorAfterSave("1200000", 800000, 800000)).toBe("1200000");
  });

  it("follows a changed one, unless the reader's own floor is there", () => {
    expect(salaryFloorAfterSave("", null, 800000)).toBe("800000");
    expect(salaryFloorAfterSave("800000", 800000, 1200000)).toBe("1200000");
    expect(salaryFloorAfterSave("800000", 800000, null)).toBe("");
    expect(salaryFloorAfterSave("250000", 800000, 1200000)).toBe("250000");
  });
});
