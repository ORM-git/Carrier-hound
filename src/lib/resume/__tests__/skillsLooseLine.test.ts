// The Resume page's skills, when the document's SKILLS heading did not survive text extraction.
//
// Measured 22 Dec 2026 on live: a plain-text PDF resume (backend engineer, nine skills including Python, SQL, AWS and
// Docker) reached the review form with identity and experience pre-filled and an EMPTY skills box. The section reader
// needs the heading on a line of its own; in a PDF it is a styled run that the extractor folds into the line above, so
// the list is in the text with nothing naming it. These cells pin the fallback that reads that line, and - just as
// importantly - the cases where it must stay out of the way.
import { describe, expect, it } from "vitest";
import { skillsFromLooseLine, unionSectionSkills } from "@/lib/resume/skillsSectionUnion";
import type { CandidateProfile } from "@/lib/resume/types";

const profile = (skills: string[]): CandidateProfile => ({
  name: "Rahul Sharma",
  email: "rahul@example.com",
  phone: "",
  location: "Bengaluru",
  headline: "Backend Engineer",
  summary: "",
  skills,
  experience: [],
  education: [],
  certifications: [],
  rawText: "",
  updatedAt: "2026-12-22T00:00:00.000Z",
});

describe("skillsFromLooseLine", () => {
  it("reads a comma-separated skills list whose heading was lost", () => {
    const text = [
      "Rahul Sharma",
      "Backend Engineer with five years building payment systems.",
      "Python, SQL, AWS, Docker, Kubernetes, Redis, PostgreSQL, Git, Linux",
      "Experience",
    ].join("\n");
    expect(skillsFromLooseLine(text)).toEqual([
      "Python",
      "SQL",
      "AWS",
      "Docker",
      "Kubernetes",
      "Redis",
      "PostgreSQL",
      "Git",
      "Linux",
    ]);
  });

  it("reads a bullet-separated list, which the comma split alone would miss", () => {
    const text = "SKILLS • Python • SQL • AWS • Docker • Terraform";
    expect(skillsFromLooseLine(text)).toEqual(["Python", "SQL", "AWS", "Docker", "Terraform"]);
  });

  it("stays out of a place line", () => {
    // Three short items, exactly like a skills list, and none of them a skill this product knows.
    expect(skillsFromLooseLine("Bengaluru, Karnataka, India")).toEqual([]);
  });

  it("stays out of a list of employers", () => {
    expect(skillsFromLooseLine("Razorpay, Zoho, Infosys, Wipro")).toEqual([]);
  });

  it("stays out of a single skill and out of prose", () => {
    expect(skillsFromLooseLine("Python")).toEqual([]);
    expect(skillsFromLooseLine("I have worked with Python, SQL and AWS for five years across two companies.")).toEqual(
      []
    );
  });
});

describe("unionSectionSkills", () => {
  it("still prefers the document's own SKILLS section when the heading survived", () => {
    const text = ["Skills", "Brand strategy, paid social, SEO, content marketing, email, analytics"].join("\n");
    const merged = unionSectionSkills(profile(["SEO"]), text);
    expect(merged.skills).toContain("paid social");
    expect(merged.skills).toContain("analytics");
    expect(merged.skills[0]).toBe("SEO");
  });

  it("falls back to the loose line when no section is found, and adds only what is missing", () => {
    const text = ["Rahul Sharma", "Python, SQL, AWS, Docker, Kubernetes"].join("\n");
    const merged = unionSectionSkills(profile(["Python", "sql"]), text);
    expect(merged.skills).toEqual(["Python", "sql", "AWS", "Docker", "Kubernetes"]);
  });

  it("leaves a profile with no skills and no list alone", () => {
    const before = profile([]);
    expect(unionSectionSkills(before, "Rahul Sharma\nBackend Engineer\nBengaluru, Karnataka, India")).toBe(before);
  });
});
