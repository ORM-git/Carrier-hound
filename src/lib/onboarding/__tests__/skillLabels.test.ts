// Row 61, 20 Dec 2026, on build 8f7e8ca3a749: a stored profile's review screen listed 14 extracted skills and three
// still carried their heading - "Frameworks & Libraries: React" and "Web: HTML5/CSS3" beside a bare "React", so React
// appeared twice. "Languages:" was stripped on the same screen, which is what made the strip look fixed when it was
// conditional: a label naming two categories joined by "&" was not in the vocabulary, and neither was "Web".
import { describe, expect, it } from "vitest";
import { cleanSkillItem, extractSectionSkills, skillsForStorage } from "../resumeProfile";
import { SKILLS_TAXONOMY } from "@/lib/resume/parser";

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

// Row 61, the two symptoms #3078 does not cover: a heading that arrived without its colon, and trailing debris that
// is not punctuation. Both are rules inside the same normaliser, so a heading is dropped and a real skill is kept
// whichever line the PDF put it on.
describe("a heading with no colon, and trailing debris, stay out of the skills", () => {
  it("drops a bare section heading", () => {
    for (const heading of ["Frameworks & Libraries", "Programming Languages", "Technical Skills", "Web Technologies", "Other Skills", "Core Competencies", "Tools & Technologies", "Skills"]) {
      expect(cleanSkillItem(heading), heading).toBeNull();
    }
  });

  it("keeps a real skill that merely looks like a heading", () => {
    for (const skill of ["Advanced SQL", "Java 8", "Python 3.x", "Docker/Kubernetes", "Node.js: Express", "Go", "R", "C++"]) {
      expect(cleanSkillItem(skill), skill).toBe(skill);
    }
  });

  it("strips a continuation marker or a trailing etc", () => {
    expect(cleanSkillItem("React (contd.)")).toBe("React");
    expect(cleanSkillItem("Python (continued)")).toBe("Python");
    expect(cleanSkillItem("Python etc.")).toBe("Python");
    expect(cleanSkillItem("SQL and more")).toBe("SQL");
    expect(cleanSkillItem("Kubernetes ...")).toBe("Kubernetes");
  });

  it("a block whose heading lost its colon stores skills only", () => {
    const skills = extractSectionSkills([
      "TECHNICAL SKILLS",
      "Frameworks & Libraries",
      "React, FastAPI (contd.)",
      "Programming Languages",
      "Python, SQL etc.",
    ]);
    expect(skills).toContain("React");
    expect(skills).toContain("Python");
    expect(skills.map((s) => s.toLowerCase())).not.toContain("frameworks & libraries");
    expect(skills.map((s) => s.toLowerCase())).not.toContain("programming languages");
  });

  it("leaves every canonical skill exactly as it is", () => {
    // The owner's rule for this field: better skills, not fewer. A rule that drops a heading must not also drop a
    // short or unfamiliar product name, so the taxonomy is the check that the repair stays a repair.
    const dropped = SKILLS_TAXONOMY.filter((s) => cleanSkillItem(s) === null);
    const altered = SKILLS_TAXONOMY.filter((s) => { const c = cleanSkillItem(s); return c !== null && c !== s; });
    expect(dropped).toEqual([]);
    expect(altered).toEqual([]);
    expect(SKILLS_TAXONOMY.length).toBe(170);
  });
});
