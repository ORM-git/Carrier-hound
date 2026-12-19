import { describe, expect, it } from "vitest";
import { omitsEligibilityPrefilter } from "@/lib/jobs/poolEligibilityOmission";

// Main, 19 Dec 2026: the omission is a narrow trade for one read - the strict pool when a location filter is on - so
// this pins the boundary of "when", which is the half a row-set test cannot see.
describe("when the strict pool leaves the eligibility prefilter out", () => {
  it("omits it only when a real location filter is on and there is an eligibility rule to apply", () => {
    expect(omitsEligibilityPrefilter({ location: "San Francisco", eligibilityActive: true, eligibilityCodeCount: 1 })).toBe(true);
    expect(omitsEligibilityPrefilter({ location: " Bengaluru ", eligibilityActive: true, eligibilityCodeCount: 2 })).toBe(true);
  });

  it("keeps it for every other shape", () => {
    expect(omitsEligibilityPrefilter({ location: "", eligibilityActive: true, eligibilityCodeCount: 1 })).toBe(false);
    expect(omitsEligibilityPrefilter({ location: null, eligibilityActive: true, eligibilityCodeCount: 1 })).toBe(false);
    expect(omitsEligibilityPrefilter({ location: "all", eligibilityActive: true, eligibilityCodeCount: 1 })).toBe(false);
    expect(omitsEligibilityPrefilter({ location: "ALL", eligibilityActive: true, eligibilityCodeCount: 1 })).toBe(false);
    expect(omitsEligibilityPrefilter({ location: "San Francisco", eligibilityActive: false, eligibilityCodeCount: 1 })).toBe(false);
    expect(omitsEligibilityPrefilter({ location: "San Francisco", eligibilityActive: true, eligibilityCodeCount: 0 })).toBe(false);
  });
});
