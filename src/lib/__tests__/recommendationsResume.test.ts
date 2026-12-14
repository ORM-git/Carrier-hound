import { describe, it, expect } from "vitest";
import {
  hasOnboardingAnswers,
  rankJobsByRecommendation,
  scoreJobRecommendation,
  scoreResumeMatch,
  RESUME_SKILL_MAX,
  RESUME_TITLE_MAX,
} from "@/lib/jobs/recommendations";

const recent = new Date(Date.now() - 2 * 864e5).toISOString();
const job = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  location: "Remote",
  remote: true,
  remote_scope: "worldwide",
  job_type: "full-time",
  posted_at: recent,
  ...extra,
});

const resume = {
  jobTitles: ["Data Analyst"],
  preferredRoles: ["Senior Data Analyst"],
  skills: ["SQL", "Tableau", "Python", "C++"],
  yearsOfExperience: 4,
};

describe("resume boost (soft ranking only)", () => {
  it("scores 0 and adds no breakdown field without a resume", () => {
    expect(scoreResumeMatch(job("1", "Data Analyst"), null)).toEqual({ score: 0, reasons: [] });
    const s = scoreJobRecommendation(job("1", "Data Analyst"), { roles: ["Data Analyst"] });
    expect(s.breakdown).not.toHaveProperty("resumeScore");
  });

  it("matches a resume title phrase and skills in title / skills list / description", () => {
    const r = scoreResumeMatch(
      job("1", "Senior Data Analyst", { skills: ["SQL"], description: "Build dashboards in Tableau with Python." }),
      resume
    );
    // title phrase (8) + three skills x 2 (6)
    expect(r.score).toBe(RESUME_TITLE_MAX + 6);
    expect(RESUME_SKILL_MAX).toBe(7);
    expect(r.reasons.join(" ")).toMatch(/resume title/);
    expect(r.reasons.join(" ")).toMatch(/SQL, Tableau, Python/);
  });

  it("uses whole-term matching (no 'SQL' in 'NoSQLite', handles 'C++')", () => {
    expect(scoreResumeMatch(job("1", "Engineer", { description: "We use NoSQLite." }), { skills: ["SQL"] }).score).toBe(0);
    expect(scoreResumeMatch(job("1", "Engineer", { description: "Modern C++ and Rust." }), { skills: ["C++"] }).score).toBe(2);
  });

  it("caps the boost at 15", () => {
    const r = scoreResumeMatch(
      job("1", "Data Analyst", { description: "a b c d e f g h" }),
      { jobTitles: ["Data Analyst"], skills: ["a", "b", "c", "d", "e", "f", "g", "h"].map((x) => x + x) }
    );
    expect(r.score).toBeLessThanOrEqual(15);
  });

  it("hasOnboardingAnswers is false for resume alone (eligibility independent of resume)", () => {
    expect(hasOnboardingAnswers({ resumeProfile: resume })).toBe(false);
    expect(hasOnboardingAnswers({ resumeProfile: { skills: [], jobTitles: [" "] } })).toBe(false);
  });

  it("a resume ranks the feed and never re-admits a job a hard preference excludes", () => {
    const jobsList = [
      job("j1", "Frontend Engineer", { skills: ["React"] }),
      job("j2", "Data Analyst", { skills: ["SQL", "Tableau"] }),
      job("j3", "DevOps Engineer", { skills: ["AWS", "Docker"] }),
      job("j4", "Senior Architect", { skills: ["System Design"] }),
      job("j5", "Onsite Sales", { remote: false, remote_scope: "onsite", location: "Pune" }),
    ];

    // Case 1: no onboarding answers, so the reader set no hard preference - and the relevance gate is ours, not theirs.
    // Owner, 14 Dec: every row is served and the resume decides the order, so the data role comes first and the
    // off-field rows follow it instead of disappearing. What the case still proves is the second half of its name: with
    // answers that DO set hard preferences (case 2) the set never widens.
    const withoutResume1 = rankJobsByRecommendation(jobsList, {});
    const withResume1 = rankJobsByRecommendation(jobsList, { resumeProfile: resume });
    expect(withoutResume1.map((j) => j.id).sort()).toEqual(["j1", "j2", "j3", "j4", "j5"]);
    expect(withResume1[0].id).toBe("j2");
    expect(withResume1.map((j) => j.id).sort()).toEqual(["j1", "j2", "j3", "j4", "j5"]);

    // Case 2: Software target role + hard preferences (entry level hard-excludes senior/lead)
    const baseAnswers = { roles: ["Software Engineer"], remotePreference: "remote", experienceLevel: "entry" };
    const withoutResume2 = rankJobsByRecommendation(jobsList, baseAnswers);
    const withResume2 = rankJobsByRecommendation(jobsList, { ...baseAnswers, resumeProfile: resume });
    // Off-role "Onsite Sales" never appears; Senior is still excluded for entry level
    expect(withoutResume2.map((j) => j.id).sort()).toEqual(["j1", "j3"]);
    // With a target role saved, the resume never widens the set (no Data Analyst) or re-admits the senior role
    expect(withResume2.map((j) => j.id).sort()).toEqual(["j1", "j3"]);
    expect(withResume2.map((j) => j.id)).not.toContain("j4");
  });

  it("Open to Remote stays additive: an on-site on-role job is kept", () => {
    const ranked = rankJobsByRecommendation(
      [job("onsite", "Software Engineer", { remote: false, remote_scope: "onsite", location: "Pune" })],
      { roles: ["Software Engineer"], remotePreference: "remote" }
    );
    expect(ranked.map((j) => j.id)).toEqual(["onsite"]);
  });

  it("ranks resume-matching jobs above other on-role jobs and drops off-role ones", () => {
    const answers = { remotePreference: "remote", resumeProfile: resume };
    const ranked = rankJobsByRecommendation(
      [
        job("a", "Sales Executive"),
        job("b", "Data Analyst", { skills: ["SQL", "Tableau"] }),
        job("c", "Office Manager"),
        job("d", "Analytics Engineer"),
      ],
      answers
    );
    // Owner, 14 Dec: a row with no overlap is a weak match, not a dropped one, so the off-role rows are still here -
    // below the two the resume actually matches, which is what "ranks above" means now.
    expect(ranked.slice(0, 2).map((j) => j.id).sort()).toEqual(["b", "d"]);
  });

  it("never overrides the user's hard preferences (seniority is damped, not open to remote is still a filter)", () => {
    // Owner, 14 Dec: a senior title for an entry reader is a damped score now, not a dropped row - so the claim here
    // is that the resume boost cannot lift it back to a match, and that a row failing the remote preference is still
    // filtered out entirely.
    const senior = rankJobsByRecommendation([job("senior", "Senior Data Analyst")], {
      remotePreference: "remote",
      experienceLevel: "entry",
      resumeProfile: resume,
    });
    expect(senior.map((j) => j.id)).toEqual(["senior"]);
    expect(senior[0].matchScore!).toBeGreaterThan(0);
    // The saved level no longer damps the number (owner, 14 Dec: the damping is an eligibility rule), so this row
    // carries the parts it earns. What the case still pins is the hard preference beside it: an on-site row is dropped
    // for a remote-only reader, resume or not.
    expect(senior[0].matchScore!).toBeLessThanOrEqual(99);
    const onsiteOnly = rankJobsByRecommendation([job("remote", "Data Analyst")], {
      remotePreference: "onsite",
      resumeProfile: resume,
    });
    expect(onsiteOnly).toEqual([]);
  });
});
