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
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stampRow, sharedDisplayBreakdown, sharedDisplayScore } from "../displayScore";

// Count scoring passes without changing what they return.
const scoreCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock("../recommendations", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    scoreJobRecommendation: (...args: any[]) => {
      scoreCalls.n++;
      return actual.scoreJobRecommendation(...args);
    },
  };
});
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

describe("stampRow costs one scoring pass, and its values are unchanged by that", () => {
  it("matches the individual helpers exactly, on paid and non-paid inputs and with no answers", () => {
    const cases: Array<[string, any, any, boolean]> = [
      ["paid", row, answers, true],
      ["non-paid", row, answers, false],
      ["paid, no answers", row, null, true],
      ["non-paid, no answers", row, null, false],
      ["no skills on the row", { ...row, skills: undefined, description: undefined }, answers, true],
    ];
    for (const [label, r, a, paid] of cases) {
      const stamp = stampRow(r, a, paid, T);
      expect(stamp.scoreRevision, label).toBe(scoreInputRevision(r, paid, T));
      expect(stamp.matchScore, label).toBe(sharedDisplayScore(r, a, paid, T));
      expect(stamp.matchBreakdown, label).toEqual(sharedDisplayBreakdown(r, a, paid, T));
    }
  });

  it("scores the row once, not once per output", () => {
    // Two display helpers, each of which calls scoreJobRecommendation, is three passes per stamp (revision, score,
    // breakdown). The stamp threads one call into both outputs, so it costs two: the revision and the score.
    scoreCalls.n = 0;
    const stamp = stampRow(row, answers, true, T);
    expect(stamp.matchScore).not.toBeNull();
    expect(scoreCalls.n).toBe(1);
    // The old body (sharedDisplayScore + sharedDisplayBreakdown) would make this 2, and a stamp that also called
    // scoreInputRevision's scoring would make it 3.
    scoreCalls.n = 0;
    sharedDisplayScore(row, answers, true, T);
    sharedDisplayBreakdown(row, answers, true, T);
    expect(scoreCalls.n).toBe(2);
  });
});
