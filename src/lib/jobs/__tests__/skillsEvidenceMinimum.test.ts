import { describe, expect, it } from "vitest";
import { scoreJobRecommendation, SKILLS_EVIDENCE_MIN } from "../recommendations";

/**
 * A posting that names one skill the reader has must not score the whole skills part.
 *
 * Measured 21 Dec 2026 on a 2,000-row pool with one reader: 71 of the 88 rows that stated a skills list named one or
 * two skills, and a one-skill posting that named a skill the reader had scored 35 of 35. With a satisfied industry
 * part and unstated experience and seniority that is raw 77.72, which printed 85 and "STRONG MATCH" on five
 * unrelated roles in one load - QA Automation, Oracle PL/SQL, AWS DevOps, a TypeScript role and a full-stack role.
 * The rule below is that a list shorter than three is not evidence, so the part is unstated and takes the same half
 * credit every unmeasured part takes.
 *
 * Both halves live in this file so neither can pass alone: one skill must NOT state the part, three must.
 */
const answers: any = {
  roles: ["Full-Stack Developer", "Backend Engineer"],
  experienceLevel: "mid",
  locations: ["India"],
  country: "India",
  countryCode: "IN",
  categories: ["engineering"],
  employmentTypes: [],
  minSalary: null,
  salaryCurrency: null,
  remotePreference: null,
  resumeProfile: {
    jobTitles: ["Software Engineer"],
    skills: ["TypeScript", "React", "Playwright"],
    yearsOfExperience: 5,
    education: [],
    location: "Bengaluru, India",
    preferredRoles: ["Software Engineer"],
  },
};
const row = (skills: string[]) => ({
  id: "t", title: "Engineer", company: "X", category: "engineering", skills,
  description: null, country_code: "IN", remote: false, job_type: "full_time",
  posted_at: new Date().toISOString(),
});
const score = (skills: string[]) => scoreJobRecommendation(row(skills) as any, answers, Date.now());

describe("the skills part needs at least three listed skills", () => {
  it("does not state the part for a posting that names one skill the reader has", () => {
    const one = score(["Playwright"]);
    expect(one.breakdown.stated.skills).toBe(false);
    expect(one.breakdown.skillsScore).toBe(0);
    // And the row scores exactly as if it had listed nothing: the unmeasured half credit, not a full match.
    const none = score([]);
    expect(one.score).toBe(none.score);
  });

  it("does not state the part for two skills, even when both match", () => {
    const two = score(["Playwright", "React"]);
    expect(two.breakdown.stated.skills).toBe(false);
    expect(two.score).toBe(score([]).score);
  });

  it("states the part for three skills, and a full match is a full 35", () => {
    const three = score(["Playwright", "React", "TypeScript"]);
    expect(three.breakdown.stated.skills).toBe(true);
    expect(Math.round(three.breakdown.skillsScore)).toBe(35);
  });

  it("still differentiates downward: three skills, none matched, is a stated zero", () => {
    const none = score(["COBOL", "Fortran", "Ada"]);
    expect(none.breakdown.stated.skills).toBe(true);
    expect(none.breakdown.skillsScore).toBe(0);
  });

  it("names the threshold it uses", () => {
    expect(SKILLS_EVIDENCE_MIN).toBe(3);
  });
});
