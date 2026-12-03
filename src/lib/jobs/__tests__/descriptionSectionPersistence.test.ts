import { describe, expect, it } from "vitest";
import { buildDescriptionSectionModel as build, contractVersion, SECTION_ORDER, type DescriptionSectionModel } from "../descriptionSectionPersistence";
import { descriptionSections, extendedDescriptionSections } from "../descriptionSections";

const section = (m: DescriptionSectionModel, key: string) => m.sections.find((s) => s.key === key)!;
const texts = (m: DescriptionSectionModel, key: string) => section(m, key).items.map((i) => i.text);

describe("buildDescriptionSectionModel (offline, unwired)", () => {
  it("turns explicit headed bullets into stable ordered sections with exact line evidence", () => {
    const description = "Responsibilities\n- Build APIs\n- Review code\nRequirements:\n* 3+ years of Go\nBenefits\n1. Paid leave";
    const m = build({ description });
    expect(m.sections.map((s) => s.key)).toEqual([...SECTION_ORDER]);
    expect(SECTION_ORDER).toEqual(["responsibilities", "requirements", "preferred", "benefits", "education", "languages", "unassigned"]);
    expect(section(m, "responsibilities")).toEqual({
      key: "responsibilities",
      status: "extracted",
      items: [
        { text: "Build APIs", evidence: [{ origin: "heading_list", line: 1, lineText: "- Build APIs", heading: "Responsibilities", headingLine: 0 }] },
        { text: "Review code", evidence: [{ origin: "heading_list", line: 2, lineText: "- Review code", heading: "Responsibilities", headingLine: 0 }] },
      ],
    });
    expect(texts(m, "requirements")).toEqual(["3+ years of Go"]);
    expect(section(m, "requirements").items[0].evidence[0]).toMatchObject({ heading: "Requirements:", headingLine: 3 });
    expect(m.normalizedText.split("\n")[4]).toBe("* 3+ years of Go"); // evidence lines index the normalized text
    expect([section(m, "preferred").status, section(m, "unassigned").status]).toEqual(["unknown", "unknown"]);
  });

  it("matches the existing parser exactly for headed items (parity)", () => {
    for (const description of [
      "Education Requirements:\n- BS in CS.\n## Languages\n* English (fluent).\nEducational Qualifications\n1. MBA preferred.",
      "&lt;h2&gt;What you'll do&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;Build R&amp;amp;D tools.&lt;/li&gt;&lt;/ul&gt;",
      "Benefits\n- Paid leave\n- Paid leave\nEqual Opportunity Employer\n- We do not discriminate.",
    ]) {
      const m = build({ description });
      const parsed = extendedDescriptionSections(description);
      for (const key of SECTION_ORDER.filter((k) => k !== "unassigned")) expect(texts(m, key), `${key}: ${description}`).toEqual(parsed[key as keyof typeof parsed]);
    }
  });

  it("keeps an unheaded paragraph after a list as unassigned, without bleeding into a section", () => {
    const m = build({ description: "Languages\n- English\nWe value a degree in Computer Science and fluent Spanish.\n- German" });
    expect(texts(m, "languages")).toEqual(["English"]);
    expect([texts(m, "education"), texts(m, "requirements")]).toEqual([[], []]);
    expect(section(m, "unassigned")).toEqual({
      key: "unassigned",
      status: "unassigned",
      items: [
        { text: "We value a degree in Computer Science and fluent Spanish.", evidence: [{ origin: "unassigned", line: 2, lineText: "We value a degree in Computer Science and fluent Spanish.", reason: "paragraph" }] },
        { text: "- German", evidence: [{ origin: "unassigned", line: 3, lineText: "- German", reason: "loose_bullet" }] },
      ],
    });
  });

  it("keeps a loose bullet without a section heading unassigned, and notes prose directly under a heading", () => {
    const loose = build({ description: "- Python experience\n- Kubernetes" });
    expect(texts(loose, "requirements")).toEqual([]);
    expect(section(loose, "unassigned").items.map((i) => i.evidence[0])).toEqual([
      { origin: "unassigned", line: 0, lineText: "- Python experience", reason: "loose_bullet" },
      { origin: "unassigned", line: 1, lineText: "- Kubernetes", reason: "loose_bullet" },
    ]);
    const prose = build({ description: "Requirements\nYou have 5 years of Go." });
    expect(texts(prose, "requirements")).toEqual([]);
    expect(section(prose, "unassigned").items[0].evidence).toEqual([{ origin: "unassigned", line: 1, lineText: "You have 5 years of Go.", reason: "prose_under_heading", heading: "Requirements", headingLine: 0 }]);
  });

  it("keeps duplicate headings in source order with each heading's provenance", () => {
    const m = build({ description: "Requirements\n- Go\n- SQL\nAbout us\nWe build tools.\nRequirements\n- AWS\n- Go" });
    expect(texts(m, "requirements")).toEqual(["Go", "SQL", "AWS"]);
    const go = section(m, "requirements").items[0];
    expect(go.evidence.map((e) => (e.origin === "heading_list" ? [e.line, e.headingLine] : e.origin))).toEqual([[1, 0], [7, 5]]); // one item, both sources
    expect(section(m, "requirements").items[2].evidence[0]).toMatchObject({ line: 6, headingLine: 5 });
    expect(texts(m, "unassigned")).toEqual(["About us", "We build tools."]);
  });

  it("returns conflicting for structured lists that disagree, keeping every side", () => {
    const m = build({ description: "Preferred Qualifications\n- Rust", structuredLists: { preferred: ["Rust", "Go"], preferred_qualifications: ["Kubernetes"] } });
    expect(section(m, "preferred").status).toBe("conflicting");
    expect(section(m, "preferred").items.map((i) => [i.text, i.evidence.map((e) => (e.origin === "structured_list" ? e.field : e.origin))])).toEqual([
      ["Rust", ["heading_list", "preferred"]],
      ["Go", ["preferred"]],
      ["Kubernetes", ["preferred_qualifications"]],
    ]);
    // A structured list that agrees with the headed list is corroboration, not conflict.
    const same = build({ description: "Benefits\n- Paid leave", structuredLists: { benefits: ["<b>Paid leave</b>"] } });
    expect(section(same, "benefits")).toMatchObject({ status: "extracted", items: [{ text: "Paid leave" }] });
    expect(section(same, "benefits").items[0].evidence.map((e) => e.origin)).toEqual(["heading_list", "structured_list"]);
  });

  it("returns unknown for a missing description instead of empty fabricated sections", () => {
    for (const description of [null, undefined, "", "   "]) {
      const m = build({ description });
      expect(m.rawDescription).toBe(description ?? null);
      expect(m.sections.map((s) => [s.key, s.status, s.items.length])).toEqual(SECTION_ORDER.map((k) => [k, "unknown", 0]));
    }
    // Structured lists still count when the description is missing.
    expect(section(build({ description: null, structuredLists: { requirements: ["Go"] } }), "requirements")).toMatchObject({ status: "extracted", items: [{ text: "Go" }] });
  });

  it("never creates education or language items from words inside a paragraph", () => {
    const m = build({ description: "A bachelor's degree in CS and fluent English are required.\nEducation is important to us.\nLanguages spoken: English, Hindi" });
    expect([texts(m, "education"), texts(m, "languages"), texts(m, "requirements")]).toEqual([[], [], []]);
    expect(texts(m, "unassigned")).toHaveLength(3);
  });

  it("keeps the raw description byte-for-byte", () => {
    const description = "  <p>Requirements</p><ul><li>Go &amp; SQL</li></ul>\r\n\tTrailing  ";
    const m = build({ description });
    expect(m.rawDescription).toBe(description);
    expect(texts(m, "requirements")).toEqual(["Go & SQL"]);
  });

  it("preserves source identity, source row id, parser version and contract version", () => {
    const m = build({ description: "Benefits\n- Paid leave", source: "lever", sourceRowId: 42, parserVersion: "descriptionSections@main" });
    expect([m.contractVersion, m.source, m.parserVersion]).toEqual(["description-section-persistence-v1", { source: "lever", sourceRowId: 42 }, "descriptionSections@main"]);
    expect(contractVersion).toBe("description-section-persistence-v1");
    expect([build({ description: "x" }).source, build({ description: "x" }).parserVersion]).toEqual([null, null]);
  });

  it("leaves the existing four-section display output unchanged when education/languages are present", () => {
    const description = "Responsibilities\n- Build tools.\nEducation\n- BS degree\nQualifications\n- Go.\nLanguages\n- English\nBenefits\n- Paid leave.";
    expect(descriptionSections(description)).toStrictEqual({ responsibilities: ["Build tools."], requirements: ["Go."], preferred: [], benefits: ["Paid leave."] });
    const m = build({ description });
    expect([texts(m, "education"), texts(m, "languages")]).toEqual([["BS degree"], ["English"]]);
  });

  it("negative control: inference from prose, keywords, employer, title or category fails", () => {
    const content = SECTION_ORDER.filter((k) => k !== "unassigned");
    const noContent = (m: DescriptionSectionModel) => expect(content.flatMap((k) => texts(m, k))).toEqual([]);
    const m = build({
      description: "We are hiring a Senior Engineer. You will build services. Requirements include Go and a degree; fluent German is a plus. We offer great benefits.",
      title: "Senior Backend Engineer",
      employer: "Fixture Corp",
      category: "software",
      skills: ["Go"],
    });
    noContent(m);
    expect(section(m, "unassigned").status).toBe("unassigned");
    const inferred = { ...m, sections: m.sections.map((s) => (s.key === "requirements" ? { ...s, status: "extracted" as const, items: [{ text: "Go", evidence: [{ origin: "unassigned" as const, line: 0, lineText: "", reason: "paragraph" as const }] }] } : s)) };
    expect(() => noContent(inferred)).toThrow();
  });
});
