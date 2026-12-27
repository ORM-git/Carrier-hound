import { describe, expect, it } from "vitest";
import { scoreJobRecommendation, SKILLS_EVIDENCE_MIN } from "../recommendations";

/**
 * A posting that names one skill the reader has must not score the whole skills part.
 *
 * Measured 21 Dec 2026 on a 2,000-row pool with one reader: 71 of the 88 rows that stated a skills list named one or
 * two skills, and a one-skill posting that named a skill the reader had scored 35 of 35. With a satisfied industry
 * part and unstated experience and seniority that is raw 77.72, which printed 85 and "STRONG MATCH" on five
 * unrelated roles in one load - QA Automation, Oracle PL/SQL, AWS DevOps, a TypeScript role and a full-stack role.
 *
 * The rule changed on 24 Dec, not its purpose. Treating a short list as UNSTATED made a posting that names two skills
 * score exactly what a posting that names none scores, which is a different defect: the owner's line is that a posting
 * naming two skills has not said nothing. So SKILLS_EVIDENCE_MIN is now a floor on the DENOMINATOR - the part is
 * measured on what the list names, against at least three - and a one-skill posting still cannot earn the whole part:
 * it earns a third of it. A posting that names nothing still earns nothing (7.2 case 3).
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

describe("a thin skills list is measured against three, not ignored", () => {
  it("states the part for a posting that names one skill the reader has, and pays a third of it", () => {
    const one = score(["Playwright"]);
    expect(one.breakdown.stated.skills).toBe(true);
    // 35/3: the denominator is the evidence minimum, so one skill the reader has is a third of the part, not all of it.
    expect(Math.round(one.breakdown.skillsScore * 100) / 100).toBe(11.67);
  });

  it("states two skills, even when both match, at two thirds of the part", () => {
    const two = score(["Playwright", "React"]);
    expect(two.breakdown.stated.skills).toBe(true);
    expect(Math.round(two.breakdown.skillsScore * 100) / 100).toBe(23.33);
  });

  it("keeps the 21 Dec defect fixed: a thin list never reaches the whole part", () => {
    // The five unrelated roles above printed 85 because a one-skill match scored 35 of 35. It cannot now: the part is
    // a third, and the row sits well below a posting that names three skills the reader has.
    const one = score(["Playwright"]);
    const three = score(["Playwright", "React", "TypeScript"]);
    expect(one.breakdown.skillsScore).toBeLessThan(three.breakdown.skillsScore);
    expect(one.score).toBeLessThan(three.score);
    expect(three.breakdown.skillsScore).toBe(35);
  });

  it("puts a thin list above a posting that names nothing, which still earns nothing", () => {
    // 7.2 case 3, unchanged: the job's silence is the one case that pays nothing for this part.
    const none = score([]);
    expect(none.breakdown.stated.skills).toBe(false);
    expect(none.breakdown.skillsScore).toBe(0);
    expect(score(["Playwright"]).score).toBeGreaterThan(none.score);
    expect(score(["Playwright", "React"]).score).toBeGreaterThan(none.score);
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
