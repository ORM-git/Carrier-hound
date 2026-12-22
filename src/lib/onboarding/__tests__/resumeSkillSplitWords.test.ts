import { describe, expect, it } from "vitest";
import { cleanSkillItem, parseResumeProfileRules } from "../resumeProfile";

/**
 * A word the PDF extractor split with a space, put back together - only when the dictionary says what it was.
 *
 * Owner report 21 Dec, on the live profiles: "Scikit - learn", "Streamli t", "K - Means", "canvas - based scrubbers",
 * "complex SQ L", "Languag es: Python", "O rCAD" and "Python (NumPy )" were stored as skills beside clean ones. The
 * PDF has the word whole; the extraction puts a space where the line broke, or where it read a hyphen as a gap, and a
 * skill with a space inside the word matches nothing, so the reader quietly loses the match and no page shows it.
 *
 * The nine items below are the whole of the class in the live data (512 distinct items, 770 rows, 43 profiles, read
 * 21 Dec after the bracket repair). The rule is dictionary-first: a join only happens when it produces a taxonomy
 * term or a list label, so nothing is invented and no model is involved.
 */
describe("a skill the extractor split with a space", () => {
  const stored: Array<[string, string]> = [
    ["Scikit - learn", "Scikit-learn"],
    ["K - Means", "K-Means"],
    ["CSIR - CSIO", "CSIR-CSIO"],
    ["canvas - based scrubbers", "canvas-based scrubbers"],
    ["Streamli t", "Streamlit"],
    ["complex SQ L", "complex SQL"],
    ["O rCAD", "OrCAD"],
    ["Python (NumPy )", "Python (NumPy)"],
    // the label is repaired first, then stripped, so the item is the skill the label was introducing
    ["Languag es: Python", "Python"],
  ];

  it("comes back as the word the PDF actually had", () => {
    for (const [damaged, repaired] of stored) expect(cleanSkillItem(damaged)).toBe(repaired);
  });

  it("leaves a dash alone when either side is a skill on its own", () => {
    // A dash between a skill and a qualifier is a separator, not a hyphen inside a word.
    expect(cleanSkillItem("Python - Advanced")).toBe("Python - Advanced");
    expect(cleanSkillItem("Power BI - Advanced")).toBe("Power BI - Advanced");
    expect(cleanSkillItem("Java - Python")).toBe("Java - Python");
  });

  it("leaves two-word skills and abbreviations alone", () => {
    for (const clean of [
      "REST API design",
      "Meta Ads",
      "Power BI",
      "Machine Learning",
      "Data Analysis",
      "Data Analysis: Pandas",
      "GitHub Actions (CI/CD)",
      "Exploratory Data Analysis (EDA)",
      "responsive design systems",
      "MS Excel & PowerPoint",
      "Embedded C",
      "Spring Boot",
      "Node.js",
      "C++",
      "iOS",
      "HTML5/CSS3",
      "A/B Testing",
      "R",
      "C",
    ]) {
      expect(cleanSkillItem(clean)).toBe(clean);
    }
  });

  it("leaves a capitalised single letter alone, so a real product name survives", () => {
    expect(cleanSkillItem("Model X")).toBe("Model X");
  });

  it("repairs a stray space only when the join is a skill the taxonomy knows", () => {
    // The rule is anchored to the dictionary and writes the taxonomy's spelling back, so a repair that fires is a
    // repair to a real skill. Anything else stays split: a split skill is visible and fixable, an invented one is not.
    expect(cleanSkillItem("P ython")).toBe("Python");
    expect(cleanSkillItem("P roducing")).toBe("P roducing");
    expect(cleanSkillItem("R studio")).toBe("R studio");
    expect(cleanSkillItem("C sharp")).toBe("C sharp");
    expect(cleanSkillItem("I think")).toBe("I think");
  });

  it("leaves a one-letter word in front of a word alone", () => {
    // The regression #3114 caught: "a" is a word, not a fragment, so a lowercase lone letter never joins. Only a
    // CAPITAL lone letter that is neither a word nor a skill is treated as the head of a broken word.
    expect(cleanSkillItem("a lot")).toBe("a lot");
    expect(cleanSkillItem("a bit")).toBe("a bit");
    expect(cleanSkillItem("a la carte")).toBe("a la carte");
  });

  it("leaves a lone letter that is a skill of its own", () => {
    // "R" and "C" are skills; the leading-letter join must not swallow them into the next word.
    expect(cleanSkillItem("R")).toBe("R");
    expect(cleanSkillItem("C")).toBe("C");
    expect(cleanSkillItem("Embedded C")).toBe("Embedded C");
  });

  it("repairs the same shapes when they arrive through the parser", () => {
    const parsed = parseResumeProfileRules(
      "Priya Sharma\nBackend Engineer\n\nSkills\nScikit - learn, Streamli t, complex SQ L, O rCAD, Docker\n"
    );
    expect(parsed.skills).toContain("Scikit-learn");
    expect(parsed.skills).toContain("Streamlit");
    expect(parsed.skills).toContain("complex SQL");
    expect(parsed.skills).toContain("OrCAD");
    expect(parsed.skills).toContain("Docker");
    expect(parsed.skills).not.toContain("Scikit - learn");
    expect(parsed.skills).not.toContain("Streamli t");
  });
});
