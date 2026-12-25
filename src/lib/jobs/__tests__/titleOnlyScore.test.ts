import { describe, expect, it } from "vitest";
import { scoreJobRecommendation, type OnboardingAnswers } from "../recommendations";
import { remapResumeScore } from "@/lib/matcher/scoring";

/**
 * Owner, 25 Dec 2026: "whatever description we have, use it to show score and category".
 *
 * A row with no description used to return no skills evidence at all - `evidencedSkillSet` bailed out on an empty
 * description - so the skills part of the score was decided by the posting's silence rather than by what the title
 * said. These cells red if that early return comes back: the first asserts the title-only row earns a skills part,
 * the second that the part is credited rather than reported as unstated, and the third pins the band movement the
 * reviewer asked to have named.
 */
const now = Date.parse("2026-12-25T00:00:00Z");
const mk = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  ({
    id, title, company: "Acme", location: "Remote", remote: true, remote_scope: "worldwide", job_type: "full-time",
    category: "engineering", country_code: "US", skills: undefined, posted_at: "2026-12-24T00:00:00Z", ...extra,
  }) as any;

const resume = {
  jobTitles: ["Frontend Engineer"],
  preferredRoles: ["Frontend Engineer"],
  skills: ["React", "TypeScript", "JavaScript"],
  yearsOfExperience: 4,
};
const base: OnboardingAnswers = {
  roles: ["Frontend Engineer"], experienceLevel: "mid", remotePreference: "remote",
  categories: ["engineering"], resumeProfile: resume,
};

describe("a row with no description is scored from its title (owner, 25 Dec)", () => {
  const titled = mk("titled", "Senior React Developer", { description: "" });
  // Level-matched on purpose: the two fixtures must differ in ONE input, the title naming a skill. "Senior" is read
  // as a level by levelFromTitle, so an unlevelled control would differ in seniority too and the cell could pass on
  // that difference alone.
  const silent = mk("silent", "Senior Warehouse Associate", { description: "" });

  it("earns a skills part from the title alone", () => {
    const s = scoreJobRecommendation(titled, base, now);
    expect(s.breakdown.skillsScore).toBeGreaterThan(0);
  });

  it("credits the skills part instead of reporting it unstated", () => {
    const s = scoreJobRecommendation(titled, base, now);
    expect(s.breakdown.stated.skills).toBe(true);
  });

  it("scores a title-bearing row above a row whose title names nothing", () => {
    const withTitle = scoreJobRecommendation(titled, base, now).score;
    const withoutTitle = scoreJobRecommendation(silent, base, now).score;
    // Reds on the old code, where both rows lost the skills part and the two numbers matched.
    expect(withTitle).toBeGreaterThan(withoutTitle);
  });

  it("moves the printed number for the title-bearing row", () => {
    // The printed number is remapResumeScore(raw), not raw, so movement has to be asserted on the printed value.
    // MOVEMENT ONLY, and the reason is a part nobody was looking at: the industry part is stated at full marks for
    // both fixtures (the job's category "engineering" meets the reader's fields, which include engineering from their
    // title), so neither raw is 0 and neither prints the 35 floor. A floor claim needs its own fixture with no stated
    // industry part, and it belongs with the weight work rather than here.
    const withTitle = remapResumeScore(scoreJobRecommendation(titled, base, now).score);
    const withoutTitle = remapResumeScore(scoreJobRecommendation(silent, base, now).score);
    expect(withTitle).toBeGreaterThan(withoutTitle);
  });
});
