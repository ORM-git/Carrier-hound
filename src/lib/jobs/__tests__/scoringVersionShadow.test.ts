import { describe, expect, it, vi } from "vitest";
import { scoreJobRecommendation, createScoreShadow, logScoreShadow, logScoreVersionPair, SHADOW_SAMPLE_CAP } from "../recommendations";
import { MATCH_SCORE_VERSION, PREVIOUS_MATCH_SCORE_VERSION } from "../../matcher/scoring";

/**
 * The 17 bump ships with the scorer it replaces still reachable, sampled per request so the feed does not pay a second
 * scorer on every row, and summarised in one line the row-75 gate can read. The rules these cells pin:
 *  - at most SHADOW_SAMPLE_CAP rows per request, spread across the request, not taken from its head;
 *  - an individual line only where the two versions disagree;
 *  - one summary line per request: rows sampled, rows changed, mean delta, max delta.
 */

const NOW = Date.UTC(2026, 11, 23);
const answers = (skills: string[], years: number) => ({
  resumeProfile: { skills, yearsOfExperience: years, jobTitles: ["Software Engineer"], preferredRoles: [] } as any,
  experienceLevel: "mid", roles: [], locations: [], employmentTypes: [], categories: [],
});
const job = { id: "shadow-1", title: "Frontend Engineer", company: "Acme", description: "We build things.", skills: ["React", "Node.js", "PostgreSQL"] } as any;
const lines = (spy: any, prefix: string) => spy.mock.calls.map((c: any[]) => String(c[0])).filter((l: string) => l.startsWith(prefix));

describe("the score version pair", () => {
  it("is 19 now and 18 is still reachable", () => {
    expect(MATCH_SCORE_VERSION).toBe(19);
    expect(PREVIOUS_MATCH_SCORE_VERSION).toBe(18);
  });

  it("caps the sample at 40 rows and spreads it across the request", () => {
    expect(SHADOW_SAMPLE_CAP).toBe(40);
    const shadow = createScoreShadow(360);
    const taken = Array.from({ length: 360 }, (_, i) => i).filter((i) => shadow.takes(i));
    expect(taken).toHaveLength(40);
    expect(new Set(taken).size).toBe(40);
    expect(taken[0]).toBe(0);
    expect(taken[taken.length - 1]).toBeGreaterThan(300);
    // a page smaller than the cap is sampled whole, and a page of zero samples nothing
    expect(Array.from({ length: 10 }, (_, i) => i).filter((i) => createScoreShadow(10).takes(i))).toHaveLength(10);
    expect(createScoreShadow(0).takes(0)).toBe(false);
  });

  it("records the deltas it sees and summarises them", () => {
    const shadow = createScoreShadow(3);
    shadow.record(80, 80);
    shadow.record(70, 30);
    shadow.record(60, 55);
    expect(shadow.summary()).toEqual({ sampled: 3, changed: 2, meanDelta: (0 + 40 + 5) / 3, maxDelta: 40 });
  });

  it("scores a sampled row by both versions and logs the pair only when they differ", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    // 19 moves a shared vocabulary table (which words put a resume in a field), not an arithmetic path inside the
    // scorer: the previous scorer reads the same field set from the same resume, so 19 and 18 agree on every row and
    // the pair writes no line. The row below is the one 17-vs-18 disagreed on (a posting that lists ten skills, one of
    // them the reader's, under the reader's own role); it is kept because AGREEMENT on it is now the property to pin -
    // same number from both versions, nothing logged, nothing counted as changed. That the pair line IS written when
    // the two versions disagree is pinned by the summary cell below, which calls logScoreVersionPair directly.
    const aliased = createScoreShadow(1);
    const silentJob = { id: "shadow-1", title: "Software Engineer", category: "engineering", skills: ["Python", ...Array.from({ length: 9 }, (_, i) => `Unheld ${i}`)] } as any;
    const silentAnswers = { ...answers(["Python", "Go"], 1), roles: ["Software Engineer"] } as any;
    // No job titles on the resume: with one, the industry part becomes stated and carries the row on its own.
    silentAnswers.resumeProfile.jobTitles = [];
    const current = scoreJobRecommendation(silentJob, silentAnswers, NOW, { shadow: aliased, shadowIndex: 0 });
    // Asked for directly, the previous scorer must answer the same number: the shadow's zero is agreement, not a
    // second scorer that never ran.
    const previous = scoreJobRecommendation(silentJob, silentAnswers, NOW, { scorerVersion: PREVIOUS_MATCH_SCORE_VERSION as 15 | 16 | 17 | 18 | 19 });
    expect(previous.score).toBe(current.score);
    // Canonical resume against a posting that STATES its level: both versions agree on all four parts, so no pair line
    // is written for it. (The plain `job` no longer qualifies as the agreeing control: since 24 Dec, 16 reads a level
    // from the resume's years and gives an unstated level 0.45, so on a row where either side is silent the two
    // versions differ by design - which is the shadow doing its job, not a logging bug.)
    const canonicalShadow = createScoreShadow(1);
    const statedJob = { ...job, title: "Senior Frontend Engineer" } as any;
    const statedAnswers = answers(["React", "Node.js", "PostgreSQL"], 3);
    (statedAnswers.resumeProfile as any).jobTitles = ["Senior Frontend Engineer"];
    scoreJobRecommendation(statedJob, statedAnswers as any, NOW, { shadow: canonicalShadow, shadowIndex: 0 });
    const pairLines = lines(spy, "[ScoreVersion] v");
    spy.mockRestore();
    expect(pairLines).toHaveLength(0);
    expect(aliased.summary()).toMatchObject({ sampled: 1, changed: 0, meanDelta: 0, maxDelta: 0 });
    expect(canonicalShadow.summary()).toMatchObject({ sampled: 1, changed: 0, meanDelta: 0, maxDelta: 0 });
  });

  it("does not run the second scorer for a row the sample did not take", () => {
    const shadow = createScoreShadow(80); // 40 of 80: the even positions
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    scoreJobRecommendation(job, answers(["ReactJS", "NodeJS", "Postgres"], 3), NOW, { shadow, shadowIndex: 1 });
    const seen = spy.mock.calls.length;
    spy.mockRestore();
    expect(seen).toBe(0);
    expect(shadow.summary().sampled).toBe(0);
  });

  it("still produces the old number when the previous scorer is asked for, and logs nothing", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const prev = scoreJobRecommendation(job, answers(["ReactJS", "NodeJS", "Postgres"], 3), NOW, { scorerVersion: 15, shadow: createScoreShadow(1), shadowIndex: 0 });
    const seen = spy.mock.calls.length;
    spy.mockRestore();
    expect(prev.score).toBeCloseTo(16.36, 1);
    expect(prev.breakdown.skillsScore).toBe(0);
    expect(seen).toBe(0);
  });

  it("writes one summary line with the counts and the deltas", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logScoreShadow({ sampled: 40, changed: 7, meanDelta: 3.214, maxDelta: 41.6 }, "recommended-page");
    logScoreVersionPair({ id: "abc" }, 70, 60);
    const out = spy.mock.calls.map((c) => String(c[0]));
    spy.mockRestore();
    expect(out[0]).toBe("[ScoreVersion] request=recommended-page sampled=40 changed=7 meanDelta=3.21 maxDelta=41.60");
    expect(out[1]).toBe("[ScoreVersion] v19=70 v18=60 job=abc");
  });
});
