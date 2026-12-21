// Row 61, 20 Dec 2026, on build 8f7e8ca3a749: a stored profile's review screen listed 14 extracted skills and three
// still carried their heading - "Frameworks & Libraries: React" and "Web: HTML5/CSS3" beside a bare "React", so React
// appeared twice. "Languages:" was stripped on the same screen, which is what made the strip look fixed when it was
// conditional: a label naming two categories joined by "&" was not in the vocabulary, and neither was "Web".
import { describe, expect, it } from "vitest";
import { cleanSkillItem, extractSectionSkills, skillsForStorage } from "../resumeProfile";

describe("a skills block's labels stay out of the skills", () => {
  it("strips a label that names two categories joined by &", () => {
    expect(cleanSkillItem("Frameworks & Libraries: React")).toBe("React");
    expect(cleanSkillItem("Tools & Technologies: Git")).toBe("Git");
    expect(cleanSkillItem("Libraries & Frameworks: FastAPI")).toBe("FastAPI");
  });

  it("strips the Web label", () => {
    expect(cleanSkillItem("Web: HTML5/CSS3")).toBe("HTML5/CSS3");
  });

  it("still strips the labels that already worked", () => {
    expect(cleanSkillItem("Languages: Java")).toBe("Java");
    expect(cleanSkillItem("Programming Languages: TypeScript")).toBe("TypeScript");
    expect(cleanSkillItem("Databases: MySQL")).toBe("MySQL");
  });

  it("keeps an item that legitimately contains a colon", () => {
    // A product name is not a category label: the vocabulary is category words, not "anything before a colon".
    expect(cleanSkillItem("Node.js: Express")).toBe("Node.js: Express");
  });

  it("leaves no label in a parsed block", () => {
    const skills = extractSectionSkills([
      "TECHNICAL SKILLS",
      "Python, SQL",
      "Frameworks & Libraries: React, FastAPI",
      "React",
      "Web: HTML5/CSS3",
      "LANGUAGES",
      "English, Hindi",
    ]);
    expect(skills).toContain("React");
    expect(skills).toContain("HTML5/CSS3");
    for (const skill of skills) expect(skill).not.toMatch(/^(?:frameworks?|libraries|web|languages?)\b.*:/i);
  });

  it("leaves one React in the stored list, not the labelled one and the bare one", () => {
    // This is the list the profile stores and the scorer reads: clean, then drop case-insensitive duplicates.
    const stored = skillsForStorage([
      "Python",
      "SQL",
      "Frameworks & Libraries: React",
      "React",
      "Web: HTML5/CSS3",
    ]);
    expect(stored.filter((s) => s.toLowerCase() === "react")).toHaveLength(1);
    expect(stored).toContain("HTML5/CSS3");
    for (const skill of stored) expect(skill).not.toMatch(/:/);
  });
});
