import { describe, expect, it } from "vitest";
import {
  contractVersion,
  normalizeEducationLanguageRequirements,
} from "../educationLanguageNormalization";
import { extractorVersion } from "../educationLanguageRequirements";

const EDU_DESC = [
  "Requirements",
  "- Bachelor's degree in Computer Science or equivalent",
  "- English fluency required",
].join("\n");

describe("normalizeEducationLanguageRequirements", () => {
  it("no_data when the description is missing or blank", () => {
    for (const description of [null, undefined, "", "   "]) {
      const m = normalizeEducationLanguageRequirements({ description });
      expect(m.status).toBe("no_data");
      expect(m.unknown).toEqual([{ field: "description", reason: "no_data" }]);
      expect(m.education).toEqual([]);
      expect(m.languages).toEqual([]);
    }
  });

  it("not_stated when a description exists but says nothing about education or languages", () => {
    const m = normalizeEducationLanguageRequirements({
      description: "Responsibilities\n- Build dashboards\n- Review pull requests",
    });
    expect(m.status).toBe("not_stated");
    expect(m.unknown).toEqual([]);
  });

  it("extracts education and language requirements with versions and provenance", () => {
    const m = normalizeEducationLanguageRequirements({
      description: EDU_DESC,
      source: "greenhouse",
      sourceRowId: "abc123",
    });
    expect(m.status).toBe("extracted");
    expect(m.contractVersion).toBe(contractVersion);
    expect(m.extractorVersion).toBe(extractorVersion);
    expect(m.education.length).toBeGreaterThan(0);
    expect(m.education[0].levels).toContain("bachelor");
    expect(m.source).toEqual({ source: "greenhouse", sourceRowId: "abc123" });
  });

  it("keeps ambiguous items verbatim and never invents requirements", () => {
    const m = normalizeEducationLanguageRequirements({
      description: "Requirements\n- No degree required",
    });
    expect(m.education).toEqual([]);
    expect(m.ambiguous.length).toBeGreaterThan(0);
  });

  it("omits the source envelope when no provenance is given", () => {
    const m = normalizeEducationLanguageRequirements({ description: EDU_DESC });
    expect(m.source).toBeNull();
    expect(m.descriptionRef).toBeNull();
  });
});
