import { describe, expect, it } from "vitest";
import { extractSkillRequirements, extractorVersion } from "../skillRequirements";
import { contractVersion, normalizeSkillRequirements, type NormalizedSkillItem, type NormalizedSkillRequirements } from "../skillRequirementNormalization";

const norm = (description: string | null, skills?: unknown, extra: Record<string, unknown> = {}) =>
  normalizeSkillRequirements({ extraction: extractSkillRequirements({ description, skills }), description, descriptionRef: description == null ? null : "desc:1", ...extra });
const req = (bullet: string) => norm(`Requirements\n- ${bullet}`);
const rows = (r: NormalizedSkillRequirements, bucket?: string) => r.items.filter((i) => !bucket || i.bucket === bucket).map((i) => [i.skill, i.bucket, i.grade]);

describe("normalizeSkillRequirements (offline, unwired)", () => {
  it("normalizes explicit required skills with explicit grade and exact provenance", () => {
    const r = req("Java is required");
    expect(r.status).toBe("extracted");
    expect(r.items).toEqual([
      { id: "required:java:explicit", skill: "java", bucket: "required", grade: "explicit", groupId: null, evidence: [{ raw: "Java", sourceText: "Java is required", provenance: "requirements_section", grade: "explicit" }] },
    ]);
  });

  it("keeps explicit preferred skills separate from required", () => {
    const r = req("Docker experience is a plus");
    expect(rows(r)).toEqual([["docker", "preferred", "explicit"]]);
    expect(rows(norm("Preferred Qualifications\n- Kubernetes is preferred"))).toEqual([["kubernetes", "preferred", "explicit"]]);
  });

  it("marks cues scoped inside one clause as scoped_cue", () => {
    expect(rows(req("Java is required, Python is preferred"))).toEqual([
      ["java", "required", "scoped_cue"],
      ["python", "preferred", "scoped_cue"],
    ]);
  });

  it("marks section-default skills section_default, not explicit", () => {
    const r = norm("Minimum Qualifications\n- 3+ years of TypeScript\nPreferred Qualifications\n- GraphQL");
    expect(rows(r)).toEqual([["typescript", "required", "section_default"], ["graphql", "preferred", "section_default"]]);
    // A cue elsewhere in the bullet does not make the uncued skill explicit.
    expect(rows(req("Must know Go; Python is a plus"))).toEqual([["golang", "required", "scoped_cue"], ["python", "preferred", "scoped_cue"]]);
  });

  it("keeps alternatives as one group with a stable id, never separate required facts", () => {
    const a = req("Python or Java");
    expect(rows(a)).toEqual([["python", "alternative", "section_default"], ["java", "alternative", "section_default"]]);
    expect(a.items.map((i) => i.groupId)).toEqual(["required:java|python", "required:java|python"]);
    expect(a.items.some((i) => i.bucket === "required")).toBe(false);
    expect(req("Java or Python").items[0].groupId).toBe("required:java|python"); // order-independent
    expect(a.alternativeGroups).toEqual([{ groupId: "required:java|python", bucket: "required", options: ["python", "java"], grade: "section_default" }]);
  });

  it("keeps negated skills negated, never counted as requirements", () => {
    const r = req("Java not required, but Python is mandatory");
    expect(rows(r)).toEqual([["python", "required", "scoped_cue"], ["java", "negated", "scoped_cue"]]);
    expect(rows(req("Can start without prior Go experience"), "required")).toEqual([]);
    expect(rows(req("Can start without prior Go experience"))).toEqual([["golang", "negated", "explicit"]]);
  });

  it("keeps required/preferred conflicts unresolved with both evidence sets", () => {
    const r = norm("Requirements\n- Python\nPreferred Qualifications\n- Python");
    expect(rows(r)).toEqual([["python", "conflict", "ambiguous"]]);
    const c = r.items[0];
    expect(c.conflict).toEqual({
      required: [{ raw: "Python", sourceText: "Python", provenance: "requirements_section", grade: "section_default" }],
      preferred: [{ raw: "Python", sourceText: "Python", provenance: "preferred_section", grade: "section_default" }],
    });
    expect(c.evidence).toHaveLength(2);
  });

  it("keeps ambiguous clauses ambiguous and their skills unspecified", () => {
    const r = req("Java and Python or Go");
    expect(rows(r)).toEqual([["java", "unspecified", "ambiguous"], ["python", "unspecified", "ambiguous"], ["golang", "unspecified", "ambiguous"]]);
    expect(r.ambiguousClauses).toEqual([{ raw: "Java and Python or Go", sourceText: "Java and Python or Go", provenance: "requirements_section" }]);
    // "optional" is an explicit cue that says nothing about wanted: unspecified, graded explicit.
    expect(rows(req("Java is optional"))).toEqual([["java", "unspecified", "explicit"]]);
  });

  it("keeps unrecognized structured skills as evidence only", () => {
    const r = norm("We build tools.", ["React", "Figma"]);
    expect(rows(r)).toEqual([["react", "unspecified", "unknown"]]);
    expect(r.unrecognizedStructuredEvidence).toEqual(["Figma"]);
    expect(r.items.some((i) => i.skill.toLowerCase() === "figma")).toBe(false);
  });

  it("returns no_data for missing input, not empty success", () => {
    const r = norm(null);
    expect(r).toMatchObject({ status: "no_data", items: [], unknown: [{ field: "description", reason: "no_data" }, { field: "structured_skills", reason: "no_data" }] });
    expect(norm("   ").status).toBe("no_data");
    // Text present but no qualifying skills: not_stated, still never "zero requirements".
    expect(norm("We use Python every day.")).toMatchObject({ status: "not_stated", items: [], unknown: [{ field: "structured_skills", reason: "no_data" }] });
    expect(norm(null, ["Go"]).status).toBe("extracted");
  });

  it("preserves extractorVersion, contractVersion, source identity and source row id", () => {
    const r = norm("Requirements\n- Java", undefined, { source: "lever", sourceRowId: 42 });
    expect([r.contractVersion, r.extractorVersion, r.source, r.descriptionRef]).toEqual([contractVersion, extractorVersion, { source: "lever", sourceRowId: 42 }, "desc:1"]);
    expect(contractVersion).toBe("skill-requirement-normalization-v1");
    expect(norm("x").source).toBeNull();
  });

  it("is deterministic", () => {
    const d = "Requirements\n- Java is required, Python is preferred\n- Go or Rust\nPreferred Qualifications\n- Java";
    expect(norm(d, ["AWS"])).toStrictEqual(norm(d, ["AWS"]));
  });

  it("negative control: prose, responsibilities, benefits, employer, title, category or related tools never create required/preferred", () => {
    const leveled = (r: NormalizedSkillRequirements) => r.items.filter((i) => i.bucket === "required" || i.bucket === "preferred");
    const r = norm(
      "About us\nWe are a React shop on AWS.\nResponsibilities\n- Write Python services\nBenefits\n- Free Docker training\nWe use Kubernetes daily.",
      undefined,
      { employer: "Java Corp", title: "Senior Python Engineer", category: "software", relatedTools: ["Spring"] },
    );
    expect(leveled(r)).toEqual([]);
    const injected: NormalizedSkillItem = { id: "required:python:explicit", skill: "python", bucket: "required", grade: "explicit", groupId: null, evidence: [] };
    expect(() => expect(leveled({ ...r, items: [injected] })).toEqual([])).toThrow();
  });
});
