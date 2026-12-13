import { describe, expect, it } from "vitest";
import {
  REMOTE_FULL_CREDIT,
  REMOTE_INELIGIBLE_CREDIT,
  REMOTE_UNKNOWN_CREDIT,
  SKILLS_EVIDENCE_CAP,
  jobHasSkillEvidence,
  scoreJobRecommendation,
} from "../recommendations";
import { remapMatchScore } from "@/lib/matcher/scoring";

const NOW = Date.parse("2026-12-13T00:00:00Z");
const answers: any = {
  roles: ["Software Engineer"],
  experienceLevel: "mid",
  remotePreference: "remote",
  employmentTypes: ["full-time"],
  locations: ["India"],
  country: "India",
  countryCode: "IN",
  skills: ["JavaScript", "React"],
  resumeProfile: {
    jobTitles: ["Software Engineer"],
    preferredRoles: ["Software Engineer"],
    skills: ["JavaScript", "React"],
    yearsOfExperience: 5,
  },
};
const baseJob = (over: any = {}) => ({
  id: "j1",
  title: "Software Engineer",
  category: "engineering",
  job_type: "full-time",
  location: "Bengaluru, India",
  remote: false,
  posted_at: new Date(NOW - 3600_000).toISOString(),
  skills: ["JavaScript", "React"],
  ...over,
});

const locationOf = (job: any) => scoreJobRecommendation(job, answers, NOW).breakdown.locationScore;

describe("the remote part asks where the remote is open (owner report 13 Dec)", () => {
  it("a worldwide remote earns the full work-model credit", () => {
    const score = locationOf(baseJob({ remote: true, location: "Remote", remote_eligibility: "worldwide" }));
    expect(score).toBe(REMOTE_FULL_CREDIT + 5);
  });

  it("an unknown remote earns partial credit: unknown is not worldwide, and not ineligible either", () => {
    const score = locationOf(baseJob({ remote: true, location: "Remote" }));
    expect(score).toBe(REMOTE_UNKNOWN_CREDIT);
    expect(REMOTE_UNKNOWN_CREDIT).toBeLessThan(REMOTE_FULL_CREDIT);
    expect(REMOTE_UNKNOWN_CREDIT).toBeGreaterThan(REMOTE_INELIGIBLE_CREDIT);
  });

  it("a remote restricted to another geography earns only the residual credit", () => {
    // Rows that reached 99% for an India reader before this change. Brazil is refused outright by the
    // location gate before scoring, which is the stricter and correct answer for it.
    for (const location of ["Remote Toronto & Vancouver", "Remote, Florida"]) {
      const score = locationOf(baseJob({ remote: true, location }));
      expect(score, location).toBe(REMOTE_INELIGIBLE_CREDIT);
    }
    expect(scoreJobRecommendation(baseJob({ remote: true, location: "Remote (Brazil)" }), answers, NOW).score).toBe(0);
  });

  it("a restricted remote that names the reader's own location still earns full credit", () => {
    const score = locationOf(baseJob({ remote: true, location: "Remote (India); Remote (Brazil)" }));
    expect(score).toBe(REMOTE_FULL_CREDIT + 10);
  });

  it("an on-site India job is untouched by the remote rule", () => {
    const score = locationOf(baseJob({ remote: false, location: "Bengaluru, India" }));
    expect(score).toBe(10);
  });
});

describe("a row with no skills evidence cannot display as a near-perfect match", () => {
  it("is capped at SKILLS_EVIDENCE_CAP, which displays at 95", () => {
    const withSkills = scoreJobRecommendation(baseJob(), answers, NOW).score;
    const withoutSkills = scoreJobRecommendation(baseJob({ skills: [] }), answers, NOW).score;
    expect(withSkills).toBeGreaterThan(SKILLS_EVIDENCE_CAP);
    expect(withoutSkills).toBe(SKILLS_EVIDENCE_CAP);
    expect(remapMatchScore(withoutSkills)).toBe(95);
    // 99 is reachable only by a row that matched on more than its name.
    expect(remapMatchScore(withoutSkills)).toBeLessThan(remapMatchScore(withSkills));
  });

  it("counts structured requirements as evidence too", () => {
    expect(jobHasSkillEvidence({ skills: null, skill_requirements: [{ skill: "React" }] })).toBe(true);
    expect(jobHasSkillEvidence({ skills: ["React"] })).toBe(true);
    expect(jobHasSkillEvidence({ skills: [], skill_requirements: null })).toBe(false);
    expect(jobHasSkillEvidence({ skills: "  " })).toBe(false);
  });
});
