import { describe, expect, it } from "vitest";
import { SKILLS_TAXONOMY } from "../resume/parser";
import {
  cleanSkillItem,
  extractSectionSkills,
  joinBrokenLines,
  joinBrokenSkillItems,
  normalizeStoredProfile,
  parseResumeProfileRules,
  splitSkillList,
} from "../onboarding/resumeProfile";

/**
 * Owner report 16 Dec, on the live Free account: the stored profile held "Sys-" and "tem Design Basics." as two
 * skills beside "Languages: Java" and "HTML5/CSS3." - one word broken over a PDF line break, one list label kept as
 * part of the first item, and a sentence period kept on the end of a name. The score reads that list (skills carry
 * 45% of it), so the debris was not cosmetic: it was the input.
 *
 * The line breaks below are the shape the PDF extraction hands the parser: one item per line inside a skills block.
 */
const MANGLED_SKILLS_BLOCK = [
  "Priya Sharma",
  "priya.sharma@example.com | +91 98765 43210",
  "Bengaluru, Karnataka, India",
  "Summary",
  "Frontend developer with three years building dashboards.",
  "Experience",
  "Frontend Developer, Acme Corp, Jan 2023 - Present",
  "Built the design system and the reporting screens.",
  "Skills",
  "Languages: Java, Python",
  "Frameworks: React, Next.js",
  "Sys-",
  "tem Design Basics.",
  "HTML5/CSS3.",
  "- Git, GitHub Actions",
  "Vue",
  "C++",
  "R",
];

describe("resume skills: line-break debris (owner report 16 Dec)", () => {
  it("rejoins a word the PDF broke at a hyphen instead of storing both halves", () => {
    const skills = extractSectionSkills(MANGLED_SKILLS_BLOCK);
    expect(skills).toContain("System Design Basics");
    expect(skills).not.toContain("Sys-");
    expect(skills).not.toContain("tem Design Basics.");
    // the halves are gone as halves, not merged into anything else
    expect(skills.filter((s) => /^(Sys-|tem\s)/.test(s))).toHaveLength(0);
  });

  it("strips a list label instead of attaching it to the first skill", () => {
    const skills = extractSectionSkills(MANGLED_SKILLS_BLOCK);
    expect(skills).toContain("Java");
    expect(skills).toContain("Python");
    expect(skills).toContain("React");
    expect(skills).toContain("Next.js");
    expect(skills.some((s) => s.includes(":"))).toBe(false);
  });

  it("drops a trailing sentence period but keeps a real dotted name", () => {
    const skills = extractSectionSkills(MANGLED_SKILLS_BLOCK);
    expect(skills).toContain("HTML5/CSS3");
    expect(skills).toContain("Next.js");
    expect(skills.some((s) => s.endsWith("."))).toBe(false);
  });

  it("drops bullet debris and keeps short real names", () => {
    const skills = extractSectionSkills(MANGLED_SKILLS_BLOCK);
    expect(skills).toContain("Git");
    expect(skills).toContain("GitHub Actions");
    expect(skills.some((s) => s.startsWith("-"))).toBe(false);
    // Better skills, not fewer: a short or unfamiliar token is not debris.
    expect(skills).toContain("Vue");
    expect(skills).toContain("C++");
    expect(skills).toContain("R");
  });

  it("keeps a resume whose skills are all lowercase rather than deleting the list", () => {
    const lines = ["Skills", "python, sql, react, node.js, aws"];
    expect(extractSectionSkills(lines)).toEqual(["python", "sql", "react", "node.js", "aws"]);
  });

  it("reads a skills heading that carries its list on the same line", () => {
    // Until 16 Dec this line matched no heading, so a resume written this way lost its whole skills list.
    expect(extractSectionSkills(["Priya Sharma", "Skills: Java, Python, SQL"])).toEqual(["Java", "Python", "SQL"]);
  });
});

describe("cleanSkillItem", () => {
  it("rejects the two halves of a split word and keeps a real mixed-case product name", () => {
    expect(cleanSkillItem("Sys-")).toBeNull();
    expect(cleanSkillItem("tem Design Basics.")).toBeNull();
    expect(cleanSkillItem("iOS App Development")).toBe("iOS App Development");
    expect(cleanSkillItem("gRPC services")).toBe("gRPC services");
  });

  it("strips labels, bullets and punctuation", () => {
    expect(cleanSkillItem("Languages: Java")).toBe("Java");
    expect(cleanSkillItem("Technical Skills: Kubernetes")).toBe("Kubernetes");
    expect(cleanSkillItem("• Docker")).toBe("Docker");
    expect(cleanSkillItem("HTML5/CSS3.")).toBe("HTML5/CSS3");
    expect(cleanSkillItem("REST APIs;")).toBe("REST APIs");
  });

  it("rejects items that are only debris", () => {
    expect(cleanSkillItem("")).toBeNull();
    expect(cleanSkillItem("•")).toBeNull();
    expect(cleanSkillItem("2024")).toBeNull();
    expect(cleanSkillItem("Skills")).toBeNull();
    expect(cleanSkillItem("Languages:")).toBeNull();
  });
});

describe("joinBrokenLines", () => {
  it("joins a broken word, and a date range broken after its dash", () => {
    expect(joinBrokenLines(["Sys-", "tem Design Basics."])).toEqual(["System Design Basics."]);
    expect(joinBrokenLines(["Acme Corp, Jan 2020 -", "Present"])).toEqual(["Acme Corp, Jan 2020 - Present"]);
  });

  it("does not join a hyphen that is a separator", () => {
    expect(joinBrokenLines(["Languages -", "Java"])).toEqual(["Languages -", "Java"]);
    expect(joinBrokenLines(["Tools-", "Python"])).toEqual(["Tools-", "Python"]);
  });
});

describe("parseResumeProfileRules on a mangled skills block", () => {
  const profile = parseResumeProfileRules(MANGLED_SKILLS_BLOCK.join("\n"), new Date("2026-12-16T00:00:00Z"));

  it("stores no fragment, no label and no trailing punctuation", () => {
    for (const s of profile.skills) {
      expect(s.endsWith("-")).toBe(false);
      expect(s.includes(":")).toBe(false);
      expect(/^tem\b/i.test(s)).toBe(false);
      expect(/^Sys-?$/.test(s)).toBe(false);
    }
  });

  it("still carries the real skills, and the years the dates state", () => {
    expect(profile.skills).toContain("System Design Basics");
    expect(profile.skills.length).toBeGreaterThanOrEqual(9);
    expect(profile.yearsOfExperience).not.toBeNull();
  });
});

/**
 * The stored rows are the ones readers are actually scored on, and nothing re-parses a stored resume on read: the feed
 * reads onboarding_resume_profiles through normalizeStoredProfile every time. So the same cleaner runs there (owner,
 * 16 Dec), and it has to be safe to run on a list that is already clean.
 */
describe("normalizeStoredProfile cleans a row written before the fix", () => {
  const STORED = {
    jobTitles: ["Frontend Developer"],
    skills: [
      "Languages: Java",
      "Sys-",
      "tem Design Basics.",
      "HTML5/CSS3.",
      "React",
      "Vue",
      "C++",
      "R",
      "Next.js",
      "- Git",
    ],
    yearsOfExperience: 3,
    education: [],
    location: "Bengaluru, Karnataka, India",
    preferredRoles: ["Frontend Developer"],
  };

  it("drops the fragments, the label and the stray period, and keeps every real skill", () => {
    const p = normalizeStoredProfile(STORED)!;
    expect(p.skills).toEqual(["Java", "System Design Basics", "HTML5/CSS3", "React", "Vue", "C++", "R", "Next.js", "Git"]);
    expect(p.yearsOfExperience).toBe(3);
  });

  it("is safe to run twice: a cleaned profile comes back identical", () => {
    const once = normalizeStoredProfile(STORED)!;
    const twice = normalizeStoredProfile(once)!;
    expect(twice).toEqual(once);
  });

  it("does not drift when the cleaner is applied to its own output item by item", () => {
    for (const s of normalizeStoredProfile(STORED)!.skills) {
      expect(cleanSkillItem(s)).toBe(s);
    }
  });
});

/**
 * The measured form of "better skills, not fewer": the cleaner runs over the 170 names the product's own skill
 * taxonomy already recognises, and every one of them comes out unchanged - none dropped, none rewritten. That is the
 * corpus the scorer and the card both speak, so a rule that survives it cannot be quietly deleting real skills.
 */
describe("the cleaner never costs a canonical skill", () => {
  it("passes all 170 taxonomy skills through untouched", () => {
    expect(SKILLS_TAXONOMY.length).toBeGreaterThanOrEqual(150);
    const dropped = SKILLS_TAXONOMY.filter((s) => cleanSkillItem(s) === null);
    const rewritten = SKILLS_TAXONOMY.filter((s) => {
      const c = cleanSkillItem(s);
      return c !== null && c !== s;
    });
    expect(dropped).toEqual([]);
    expect(rewritten).toEqual([]);
  });
});

/**
 * Found on the live stored row after #2568 deployed: cleaning each item on its own turned two fragments into one
 * meaningless one. "Google Cloud Plat-" was dropped and "form (GCP)." survived as a skill. The head has to be joined to
 * the tail before anything is stripped, or the fix invents a new artefact.
 */
describe("a stored list joins a broken word before it is cleaned", () => {
  it("joins the head of a broken word to the item after it", () => {
    expect(joinBrokenSkillItems(["Google Cloud Plat-", "form (GCP)."])).toEqual(["Google Cloud Platform (GCP)."]);
    expect(joinBrokenSkillItems(["Sys-", "tem Design Basics."])).toEqual(["System Design Basics."]);
    expect(joinBrokenSkillItems(["React", "Node.js"])).toEqual(["React", "Node.js"]);
  });

  it("joins the halves of a bracketed list the line splitter cut at a comma", () => {
    expect(joinBrokenSkillItems(["SQL (PostgreSQL", "MySQL)"])).toEqual(["SQL (PostgreSQL, MySQL)"]);
    expect(joinBrokenSkillItems(["Git [GitHub", "GitLab]", "Docker"])).toEqual(["Git [GitHub, GitLab]", "Docker"]);
    expect(joinBrokenSkillItems(["SQL (PostgreSQL, MySQL)", "Redis"])).toEqual(["SQL (PostgreSQL, MySQL)", "Redis"]);
  });

  it("does not join when the next item does not continue the word", () => {
    expect(joinBrokenSkillItems(["Tools-", "Python"])).toEqual(["Tools-", "Python"]);
    expect(joinBrokenSkillItems(["Sys-"])).toEqual(["Sys-"]);
  });

  it("stores the joined name and never the tail on its own", () => {
    const stored = {
      jobTitles: [],
      skills: ["Developer Tools & Platforms: Git", "GitHub", "Docker", "Google Cloud Plat-", "form (GCP).", "Sys-", "tem Design Basics.", "React"],
      yearsOfExperience: null,
      education: [],
      location: null,
      preferredRoles: [],
    };
    const p = normalizeStoredProfile(stored)!;
    expect(p.skills).toContain("Google Cloud Platform (GCP)");
    expect(p.skills).toContain("System Design Basics");
    expect(p.skills.some((s) => s.startsWith("form (GCP"))).toBe(false);
    expect(p.skills.some((s) => s.endsWith("-"))).toBe(false);
  });

  it("stores a bracketed list whole instead of two halves", () => {
    const stored = {
      jobTitles: [],
      skills: ["Languages: Java", "Python", "SQL (PostgreSQL", "MySQL)", "HTML5/CSS3.", "React"],
      yearsOfExperience: null,
      education: [],
      location: null,
      preferredRoles: [],
    };
    const p = normalizeStoredProfile(stored)!;
    expect(p.skills).toContain("SQL (PostgreSQL, MySQL)");
    expect(p.skills.some((s) => s === "SQL (PostgreSQL")).toBe(false);
    expect(p.skills.some((s) => s === "MySQL)")).toBe(false);
  });
});

/**
 * Owner report 16 Dec, same document: "SQL (PostgreSQL, MySQL)" was stored as two skills, "SQL (PostgreSQL" and
 * "MySQL)", because the comma inside the parentheses was read as a separator. The parentheses are part of one item.
 */
describe("a comma inside brackets does not split a skill", () => {
  it("keeps a bracketed list together", () => {
    expect(splitSkillList("SQL (PostgreSQL, MySQL), Redis")).toEqual(["SQL (PostgreSQL, MySQL)", " Redis"]);
    expect(splitSkillList("Languages: Java, Python")).toEqual(["Languages: Java", " Python"]);
    expect(splitSkillList("Git [GitHub, GitLab]; Docker")).toEqual(["Git [GitHub, GitLab]", " Docker"]);
  });

  it("treats an unbalanced bracket as inside, rather than splitting the rest of the line", () => {
    expect(splitSkillList("SQL (PostgreSQL, MySQL")).toEqual(["SQL (PostgreSQL, MySQL"]);
  });

  it("keeps every usable skill on a line whose bracket never closes", () => {
    // The keeper's case, measured end to end: with the depth-aware split alone this line collapses to one
    // over-long item and the filter drops it, so a reader loses all five skills where they used to lose one.
    // The fallback splits the line the plain way when nothing survives, so the line yields what it yields today.
    expect(extractSectionSkills(["Skills", "\u2022 Java (Spring Boot, Python, Go, Rust, Docker"]))
      .toEqual(["Java (Spring Boot", "Python", "Go", "Rust", "Docker"]);
  });

  it("keeps a short unclosed bracket whole through the real section reader", () => {
    expect(extractSectionSkills(["Skills", "\u2022 SQL (PostgreSQL, MySQL"]))
      .toEqual(["SQL (PostgreSQL, MySQL"]);
  });

  it("stores the bracketed skill as one item from a real section", () => {
    const skills = extractSectionSkills(["Skills", "• Languages: Java, Python, JavaScript (ES6+), SQL (PostgreSQL, MySQL), HTML5/CSS3."]);
    expect(skills).toContain("SQL (PostgreSQL, MySQL)");
    expect(skills).not.toContain("SQL (PostgreSQL");
    expect(skills).not.toContain("MySQL)");
    expect(skills).toContain("JavaScript (ES6+)");
    expect(skills).toContain("HTML5/CSS3");
  });
});
