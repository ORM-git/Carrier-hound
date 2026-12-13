/**
 * One instant per response, made structural rather than tested.
 *
 * The static guard (#1977, ec860256) checks that scoring calls receive their instant as an argument. It cannot see an
 * instant computed outside a scoring call, so a route that reads Date.now() twice still passes it. stampRow removes the
 * clock from the stamping path entirely: the instant is an argument, and there is nothing in scope to read a second time.
 *
 * The stamp in the routes was already correct by inspection - /api/jobs/search takes one instant and passes that same
 * value to the revision, the score and the breakdown. This is not a bug fix; it is making a correct behaviour
 * impossible to break silently. A naive clock-injection test cannot prove it from outside the handler: that route reads
 * Date.now() nine times for windows, deadlines and timings, so a clock that jumps between reads changes the query rather
 * than the stamp.
 */
import { describe, expect, it } from "vitest";
import { stampRow } from "../displayScore";
import { scoreInputRevision, remapMatchScore } from "@/lib/matcher/scoring";
import { scoreJobRecommendation } from "../recommendations";

const T = Date.parse("2026-12-13T00:00:00Z");
const LATER = T + 30 * 86_400_000;
const answers: any = {
  roles: ["Software Engineer"], experienceLevel: "mid", remotePreference: "remote", employmentTypes: ["full-time"],
  locations: ["India"], country: "India", countryCode: "IN", skills: ["React", "TypeScript"],
};
const row = {
  id: "s1", title: "Software Engineer", category: "engineering", location: "Bengaluru, India", remote: false,
  job_type: "full-time", country_code: "IN", skills: ["React"], description: "React TypeScript",
  posted_at: new Date(T - 3 * 3600e3).toISOString(),
};

describe("stampRow stamps one instant", () => {
  it("every output is computed from the instant it was given, not from a clock", () => {
    const stamp = stampRow(row, answers, true, T);
    expect(stamp.scoreRevision).toBe(scoreInputRevision(row, true, T));
    expect(stamp.matchScore).toBe(remapMatchScore(scoreJobRecommendation(row as any, answers, T).score));
    expect(stamp.matchBreakdown).not.toBeNull();
    // The three agree with each other because they agree with the one argument.
    expect(stamp.matchScore).toBe(remapMatchScore(scoreJobRecommendation(row as any, answers, T).score));
  });

  it("a different instant produces a different stamp, so the argument is genuinely used", () => {
    const a = stampRow(row, answers, true, T);
    const b = stampRow(row, answers, true, LATER);
    expect(a.scoreRevision).not.toBe(b.scoreRevision);
    expect(a.matchScore).not.toBe(b.matchScore);
  });

  it("is pure: the same arguments give the same stamp, whatever the wall clock says", () => {
    const realNow = Date.now;
    try {
      Date.now = () => LATER;
      const first = stampRow(row, answers, true, T);
      Date.now = () => T + 1000;
      const second = stampRow(row, answers, true, T);
      expect(second).toEqual(first);
    } finally { Date.now = realNow; }
  });

  it("carries the paid/free distinction through to the revision", () => {
    expect(stampRow(row, answers, true, T).scoreRevision).toContain(".p.");
    expect(stampRow(row, answers, false, T).scoreRevision).toContain(".f.");
  });
});
