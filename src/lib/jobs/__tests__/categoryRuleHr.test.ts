import { describe, it, expect } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * Owner, 11 Dec: the hr branch tested `combined.includes('hr ')` against a string that always has a trailing space
 * (`${title} ${tags}`), so any title ending in "hr" matched a pay rate and any title containing "hr " matched inside a
 * word. These are the live titles that were filed hr because of it, plus the ones that must keep working.
 */
describe("ingest category rule: hr is a whole word, not a substring", () => {
  const falsePositives = [
    "BCBA in Columbus, GA: Work From Home, $55-$85/hr",
    "BCBA in Albany, GA: Fully Remote Option, $55-$85/hr",
    "BCBA in Carrollton, GA: Video Intakes, $55-$85/hr",
    "CDL-A Driver — $29/hr + $5,000 Sign-On Bonus",
    "Stand Up Forklift Operator - 12 Hour Nights - Rotating Weekends + $2/hr Nights Premium",
    "Finishing Operator (3rd shift, Sun-Thurs 11pm-7am) - $17/hr",
    "Concierge: PT, Every Other Weekend $17/Hr",
    "Atos Duales Studium für das Jahr 2027",
    "EHR Training and Enablement",
  ];

  it.each(falsePositives)("no longer labels %s as hr", (title) => {
    expect(detectCategory(title)).not.toBe("hr");
  });

  it("still labels real HR roles hr", () => {
    for (const title of [
      "HR Manager",
      "Senior HR Business Partner",
      "HR Director",
      "HRBP",
      "Recruiter",
      "Senior Recruiter, GTM",
      "Recruiting Coordinator (Contract)",
      "Talent Acquisition Partner (GTM)",
      "Human Resources Manager",
    ]) {
      expect(detectCategory(title), title).toBe("hr");
    }
  });

  it("records that 'people operations' is still not hr at ingest (pre-existing, unchanged here)", () => {
    // The hr branch never listed it, so the operations branch wins. The API-side term list does include it, so the two
    // disagree today; that is a separate decision, not a regression from this change.
    expect(detectCategory("People Operations Partner")).toBe("operations");
  });

  it("keeps a department tag that says HR, and a pay rate in the tag still does not", () => {
    expect(detectCategory("Operations Coordinator", ["Human Resources"])).toBe("hr");
    expect(detectCategory("Warehouse Associate", ["$18/hr"])).not.toBe("hr");
  });
});
