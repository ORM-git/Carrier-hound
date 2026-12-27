/**
 * Row 371: the same skill spelled two ways must score the same.
 *
 * ReactJS, React.js and React are one skill (owner, 27 Dec: "that is a normalisation bug, not a policy choice"), so the
 * assertion is EQUALITY, not a tolerance. A tolerance would let a normalisation gap hide inside it: a 10% band is wide
 * enough to cover the whole skills part on a row where the only thing the reader and the posting share is that skill.
 *
 * The profiles below differ in one field and nothing else - the spelling of the first skill. The job row, the roles,
 * the years and the other two skills are the same object.
 *
 * The two job rows are real rows from the read that raised this (build b035b0c56080 / commit d80ca7e7, 08:35 IST, Pro
 * verify account, GET /api/jobs/search?q=Full+Stack+Developer&country_code=IN&pageSize=10, profile skills exactly
 * "ReactJS, NodeJS, Postgres"). ad0b5298 read 35 there and bbc684d4 read 65. They are kept because they sit at
 * different points of the scale and bbc684d4 actually lists React and Node.js, which is the case a spelling gap moves.
 * That read establishes those numbers; it does not establish the comparison, because the second profile was never
 * staged against the live API. This cell is the comparison. It asserts the two spellings agree with each other, not
 * that they reproduce 35 and 65: the profile's non-skill fields are not known from that read, so a reconstruction here
 * scores bbc684d4 at 43 rather than 65, and pinning a number this cell cannot honestly derive would be worse than
 * pinning none.
 */
import { describe, expect, it } from "vitest";
import { sharedDisplayBreakdown, sharedDisplayScore } from "../displayScore";
import { scoreJobRecommendation } from "../recommendations";
import { skillMatchKey } from "@/lib/matcher/scoring";
import { skillKey } from "../skillKey";

const boschRow = {
  id: "ad0b5298-e6fe-4e4e-bfb0-937047d6a51c",
  title: "Full Stack Developer _DC_.NET + Angular_7 to 8 yrs",
  company: "Bosch Group",
  skills: ["C#", "Angular"],
  category: "engineering",
  description: "Full Stack Developer _DC_.NET + Angular_7 to 8 yrs",
  posted_at: "2026-12-15",
  remote: false,
  country_code: "IN",
  location: "India",
};

const weekdayRow = {
  id: "bbc684d4-faca-41e6-b661-6826b9d5e482",
  title: "Senior Full Stack Developer",
  company: "Weekday AI",
  skills: ["JavaScript", "TypeScript", "React", "Next.js", "Node.js", "Microservices", "AWS", "GCP", "UI/UX", "Git", "Agile", "Scrum", "OAuth"],
  category: "engineering",
  description: "",
  posted_at: "2026-12-23",
  remote: false,
  country_code: "IN",
  location: "India",
};

const NOW = 1766810000000; // one instant for every comparison, so recency cannot explain a difference

function answersWith(firstSkill: string) {
  return {
    roles: ["Full Stack Developer"],
    resumeProfile: {
      jobTitles: ["Full Stack Developer"],
      skills: [firstSkill, "NodeJS", "Postgres"],
      yearsOfExperience: 6,
      education: [],
      location: null,
    },
  } as any;
}

const SAME_SKILL = ["ReactJS", "React.js", "React"];

describe("row 371: ReactJS and React.js are one skill to the score", () => {
  for (const row of [boschRow, weekdayRow]) {
    for (const spelling of SAME_SKILL.slice(1)) {
      it(`${row.id.slice(0, 8)}: "ReactJS" and "${spelling}" score the same number`, () => {
        const a = answersWith("ReactJS");
        const b = answersWith(spelling);
        expect(scoreJobRecommendation(row as any, b, NOW).score).toBe(scoreJobRecommendation(row as any, a, NOW).score);
        expect(sharedDisplayScore(row as any, b, true, NOW)).toBe(sharedDisplayScore(row as any, a, true, NOW));
      });

      it(`${row.id.slice(0, 8)}: and the skills part itself is the same, not just the total`, () => {
        const a = sharedDisplayBreakdown(row as any, answersWith("ReactJS"), true, NOW)!;
        const b = sharedDisplayBreakdown(row as any, answersWith(spelling), true, NOW)!;
        expect(b.skills).toBe(a.skills);
      });
    }
  }

  it("the equality is not two silent zeroes: on the row that lists React, the skills part is credited", () => {
    // Without this, the cells above would pass on a row where neither spelling matched anything - equal for the wrong
    // reason. bbc684d4 lists React and Node.js, so a profile spelling React is covered and the part is above zero.
    const b = sharedDisplayBreakdown(weekdayRow as any, answersWith("ReactJS"), true, NOW)!;
    expect(b.skills).toBeGreaterThan(0);
  });

  it("and the skills part does discriminate, which is what makes the equality mean something", () => {
    // React Native is a different skill (the alias table keeps it separate), so the same row scores the skills part
    // differently for it. If this ever came out equal to React's, the cell above would be measuring nothing.
    const react = sharedDisplayBreakdown(weekdayRow as any, answersWith("ReactJS"), true, NOW)!.skills;
    const reactNative = sharedDisplayBreakdown(weekdayRow as any, answersWith("React Native"), true, NOW)!.skills;
    expect(reactNative).not.toBe(react);
  });

  it("the spellings are different raw keys and one canonical key", () => {
    // skillKey is the pre-alias key the older scorer compared by; skillMatchKey is what the score compares by now.
    expect(skillKey("ReactJS")).not.toBe(skillKey("React.js"));
    expect(skillMatchKey("ReactJS")).toBe(skillMatchKey("React.js"));
    expect(skillMatchKey("ReactJS")).toBe(skillMatchKey("React"));
    expect(skillMatchKey("React Native")).not.toBe(skillMatchKey("React"));
  });
});
