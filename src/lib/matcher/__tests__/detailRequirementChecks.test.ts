import { describe, expect, it } from "vitest";
import { computeDetailRequirementChecks } from "../detailRequirementChecks";

const DESCRIPTION = ["FIXTURE description.", "", "Requirements", "- React", "- Kubernetes"].join("\n");
const job = { description: DESCRIPTION, skills: ["React", "SQL"] };
const candidateSkills = ["React", "SQL"];

describe("the requirement checklist is Pro-gated where the page computes it", () => {
  it("a Free viewer gets no checklist, even with a full profile and a real requirements list", () => {
    // The mutation this guards: delete `!proFieldsVisible` from the gate and this goes red.
    expect(computeDetailRequirementChecks({ shown: job, proFieldsVisible: false, candidateSkills })).toBeNull();
  });

  it("a Pro viewer gets the computed states", () => {
    const checks = computeDetailRequirementChecks({ shown: job, proFieldsVisible: true, candidateSkills });
    expect(checks).not.toBeNull();
    expect(checks!.length).toBeGreaterThan(0);
    expect(checks!.some((c) => c.verdict === "match")).toBe(true);
    expect(checks!.some((c) => c.verdict !== "match")).toBe(true);
  });

  it("no profile is no checklist: a tick list against no skills would cross every requirement", () => {
    expect(computeDetailRequirementChecks({ shown: job, proFieldsVisible: true, candidateSkills: null })).toBeNull();
    expect(computeDetailRequirementChecks({ shown: job, proFieldsVisible: true, candidateSkills: [] })).toBeNull();
  });

  it("no requirements is no checklist", () => {
    expect(
      computeDetailRequirementChecks({ shown: { description: "Just prose.", skills: ["React"] }, proFieldsVisible: true, candidateSkills })
    ).toBeNull();
  });

  it("no job is no checklist", () => {
    expect(computeDetailRequirementChecks({ shown: null, proFieldsVisible: true, candidateSkills })).toBeNull();
  });
});
