import { describe, expect, it } from "vitest";
import { applicantLabel } from "../applicantLabel";

describe("applicantLabel", () => {
  it("uses the reference wording", () => {
    expect(applicantLabel(50)).toBe("50 applicants");
    expect(applicantLabel(25, { atLeast: true })).toBe("25+ applicants");
    expect(applicantLabel(1)).toBe("1 applicant");
  });

  it("prints nothing when the source gave no count", () => {
    for (const v of [null, undefined, Number.NaN, -3]) expect(applicantLabel(v as any)).toBeNull();
  });
});
