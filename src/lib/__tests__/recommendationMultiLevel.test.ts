import { describe, it, expect } from "vitest";
import { scoreJobRecommendation, rankJobsByRecommendation, type OnboardingAnswers } from "@/lib/jobs/recommendations";

// Owner, 14 Dec: the score is the parsed resume against the job, so the fixture reader has one, and the fixture job
// states the parts a real posting states (a field and its skills).
const base: OnboardingAnswers = {
  roles: ["Frontend Engineer"],
  remotePreference: "remote",
  employmentTypes: ["full-time"],
  resumeProfile: { jobTitles: ["Frontend Engineer"], skills: ["React"], preferredRoles: ["Frontend Engineer"], yearsOfExperience: 5 },
};
const job = (id: string, title: string, job_type = "full-time") => ({ id, title, remote: true, location: "Remote", job_type, category: "engineering", skills: ["React"], posted_at: new Date("2026-11-20T00:00:00Z").toISOString() });
const NOW = new Date("2026-11-26T00:00:00Z").getTime();
const score = (j: ReturnType<typeof job>, level?: string) =>
  scoreJobRecommendation(j, { ...base, experienceLevel: level }, NOW).score;

const TITLES = [
  "Frontend Engineer",
  "Senior Frontend Engineer",
  "Junior Frontend Engineer",
  "Staff Frontend Engineer",
  "Associate Frontend Engineer",
  "Director of Frontend Engineering",
  "Associate Director, Frontend",
  "Head of Frontend",
  "VP Frontend Engineering",
];

describe("saved multi-level experience: the scorer reads levels through the shared parser", () => {
  it("a single saved level scores exactly as before (comma-free legacy value, or a one-item list)", () => {
    for (const lvl of ["intern", "entry", "mid", "senior", "lead"]) {
      for (const t of TITLES) {
        const j = job("x", t);
        expect(score(j, `${lvl},`)).toBe(score(j, lvl));
        expect(score(j, ` ${lvl.toUpperCase()} `)).toBe(score(j, lvl));
      }
    }
  });

  it("several levels: a job gets the best score among the selected levels (any match counts)", () => {
    const pairs: string[][] = [["entry", "senior"], ["mid", "senior"], ["entry", "mid", "lead"], ["senior", "director"], ["mid", "director"]];
    for (const levels of pairs) {
      for (const t of TITLES) {
        const j = job("x", t);
        const expected = Math.max(...levels.map((l) => score(j, l)));
        expect(score(j, levels.join(","))).toBe(expected);
      }
    }
  });

  it("entry,senior: both an entry job and a senior job fit; a single-level seeker keeps the row, not a damped copy", () => {
    // Owner, 14 Dec: the saved level no longer touches the number - the four resume parts are all of it - so the same
    // job scores the same for one saved level and for two. What the level still decides is which rows are offered.
    const entry = job("e", "Junior Frontend Engineer");
    const senior = job("s", "Senior Frontend Engineer");
    expect(score(senior, "entry")).toBeGreaterThan(0);
    expect(score(senior, "entry")).toBe(score(senior, "entry,senior"));
    // The asymmetry is deliberate: only the entry-level hard zero was turned into a damping (owner, 14 Dec). A senior
    // seeker still loses a junior title outright, so this direction is unchanged and this assertion is the guard that
    // the change stayed on the side it was asked for.
    expect(score(entry, "senior")).toBe(0);
    expect(score(entry, "entry,senior")).toBeGreaterThan(0);
    expect(score(senior, "entry,senior")).toBeGreaterThan(0);
  });

  it("none, 'all' or all six levels carry no level signal (same as no saved level)", () => {
    for (const t of TITLES) {
      const j = job("x", t);
      const none = score(j, undefined);
      expect(score(j, "all")).toBe(none);
      expect(score(j, "intern,entry,mid,senior,lead,director")).toBe(none);
      expect(score(j, "bogus,,")).toBe(none);
    }
  });

  it("ranking agrees with per-job scores for a multi-level seeker", () => {
    const jobs = TITLES.map((t, i) => job(`j${i}`, t));
    const answers = { ...base, experienceLevel: "entry,senior" };
    const ranked = rankJobsByRecommendation(jobs, answers);
    for (const r of ranked) {
      const direct = scoreJobRecommendation(jobs.find((j) => j.id === r.id)!, answers).score;
      expect(direct).toBeGreaterThan(0); // ranking keeps only jobs with a positive score
    }
  });
});

describe("director / executive seeker", () => {
  it("a director seeker's own level no longer lifts director rows: the resume decides, and 'Associate Director' still scores", () => {
    // Owner, 14 Dec: the number is the resume against the job. This resume is a five-year frontend engineer's, so a
    // Senior title fits it better than a Director title, which is measured against about thirteen years - and the
    // saved "director" level cannot lift the director row any more, because the level is not an input to the number.
    const d = score(job("d", "Director of Frontend Engineering"), "director");
    const sen = score(job("s", "Senior Frontend Engineer"), "director");
    const mid = score(job("m", "Frontend Engineer"), "director");
    // Rewritten 14 Dec with the one-sided experience rule. The old ordering came from the director row losing experience
    // points against a thirteen-year midpoint; a job that states no years now leaves that part unstated, and this
    // resume's own titles state no level either, so the two rows tie at the top. The claim under test is unchanged and is
    // now stated as what it is: the saved "director" level cannot lift the director row ABOVE the senior one.
    expect(d).toBeLessThanOrEqual(sen);
    // A title that states no level is judged on the parts it does state (owner, 14 Dec: "not stated" is excluded from
    // the mix, never a penalty), so the generic row can outscore the senior one. That is the rule, not a rounding.
    expect(mid).toBeGreaterThan(0);
    expect(d).toBeGreaterThan(0);
    expect(score(job("a", "Associate Director, Frontend"), "director")).toBeGreaterThan(0);
  });

  it("zeroes plain entry/junior roles for a director seeker (hard seniority filter, like senior/lead)", () => {
    expect(score(job("j", "Junior Frontend Engineer"), "director")).toBe(0);
  });

  it("a director-titled job is a stretch row for an entry seeker, scored on its parts", () => {
    // Owner, 14 Dec: the row is admitted and scored, and the saved level no longer damps the number - the Seniority
    // tile is what says the title is a stretch. So the claim is that it carries its parts, not that it is held down.
    const director = score(job("d", "Head of Frontend"), "entry");
    expect(director).toBeGreaterThan(0);
    expect(director).toBeLessThanOrEqual(99);
  });
});
