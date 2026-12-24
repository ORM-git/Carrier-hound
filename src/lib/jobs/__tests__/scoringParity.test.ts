/**
 * The scorer parity harness's own cells (24 Dec 2026).
 *
 * What is proven here, and what is deliberately not:
 *   * the fixture covers the edge cases the score depends on, so a port cannot pass by covering the easy rows;
 *   * the live scorer is deterministic on that fixture at a fixed clock - the golden is stable before anything is judged
 *     against it;
 *   * the live scorer and the frozen copy in `recommendations.legacy.ts` are compared, and any drift between them is
 *     reported as a finding rather than asserted away. A scorer that has drifted from its own frozen copy by more than the
 *     changes we intended is worth knowing about.
 *
 * NOT proven here: anything about a SQL implementation. There is none yet, and the harness exists so that when there is
 * one, it can be judged. A comparator that has never seen a disagreement is untested, so one cell below feeds it a
 * deliberately wrong candidate and asserts it is caught.
 */
import { describe, it, expect } from "vitest";
import { scoreJobRecommendation } from "@/lib/jobs/recommendations";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";
import { scoreJobRecommendation as legacyScoreJobRecommendation } from "./recommendations.legacy";
import {
  PARITY_JOBS,
  PARITY_READERS,
  runFixture,
  liveScoreOf,
  diffAgainst,
  PARITY_NOW,
  type ReaderResult,
} from "./scoringParity";

const live = () => runFixture(scoreJobRecommendation as any, liveScoreOf);
const legacy = () => runFixture(legacyScoreJobRecommendation as any, liveScoreOf);

describe("the scoring parity fixture", () => {
  it("covers every edge case the score depends on, so a port cannot pass on the easy rows alone", () => {
    const jobIds = PARITY_JOBS.map((j) => j.id);
    const readerIds = PARITY_READERS.map((r) => r.id);

    // The cases that decide whether a part is null or zero, and whether a row is ineligible or merely low.
    expect(jobIds).toContain("job-no-skills-no-description");
    expect(jobIds).toContain("job-no-skills-with-description");
    expect(jobIds).toContain("job-description-only-match");
    expect(jobIds).toContain("job-no-industry");
    expect(jobIds).toContain("job-far-above-level");
    expect(jobIds).toContain("job-old-row");

    expect(readerIds).toContain("no-resume");
    expect(readerIds).toContain("resume-no-skills");
    expect(readerIds).toContain("resume-every-part-stated");
    expect(readerIds).toContain("resume-no-industry");
    expect(readerIds).toContain("resume-junior");
    expect(readerIds).toContain("resume-preferred-skills");

    // Every case carries its reason, so the next person extending the fixture has to say why.
    for (const j of PARITY_JOBS) expect(j.why.length, `${j.id} needs a reason`).toBeGreaterThan(20);
    for (const r of PARITY_READERS) expect(r.why.length, `${r.id} needs a reason`).toBeGreaterThan(20);
  });

  it("is deterministic at a fixed clock, so the golden cannot drift by itself", () => {
    const first = live();
    const second = live();
    expect(diffAgainst(first, second)).toEqual([]);
  });

  it("scores a reader with no resume at zero AND flags nothing as stated - the null gate is one layer up", () => {
    // The scorer's own contract, read off the code rather than assumed: `scoreJobRecommendation` returns 0 for a reader
    // with no resume signals, and every part comes back `stated: false`. The null a reader sees comes from
    // `sharedDisplayScore`, which refuses to score at all without a resume - so the harness pins BOTH layers, because a
    // port that only reproduces the number would rank a guest's feed.
    const noResume = live().find((r) => r.readerId === "no-resume");
    expect(noResume, "the no-resume reader produced a list").toBeTruthy();
    for (const row of noResume!.rows) {
      expect(row.score, `${row.jobId} scores 0 at the scorer layer`).toBe(0);
      expect(row.breakdown?.stated?.skills, `${row.jobId} states no part for a reader with no resume`).toBe(false);
    }
    // And the layer above declines to score at all, which is what the feed actually shows.
    expect(sharedDisplayScore(PARITY_JOBS[0].row, PARITY_READERS[0].answers as any, true, PARITY_NOW)).toBeNull();
  });

  it("marks a part neither side states as not-stated, rather than counting it as a zero", () => {
    const stated = live().find((r) => r.readerId === "resume-every-part-stated");
    const row = stated!.rows.find((r) => r.jobId === "job-no-skills-no-description");
    expect(row, "the row is in the list").toBeTruthy();
    // The sum carries 0 for the part, and `stated` is what separates "earned nothing" from "could not be compared".
    expect(row!.breakdown?.skillsScore).toBe(0);
    expect(row!.breakdown?.stated?.skills, "a part neither side states is flagged, never counted as a miss").toBe(false);
  });

  it("marks the skills part as stated when the description supplies what the skills column did not", () => {
    const stated = live().find((r) => r.readerId === "resume-every-part-stated");
    const derived = stated!.rows.find((r) => r.jobId === "job-no-skills-with-description");
    const absent = stated!.rows.find((r) => r.jobId === "job-no-skills-no-description");
    expect(derived!.breakdown?.stated?.skills, "the description supplies what the skills column did not").toBe(true);
    expect(absent!.breakdown?.stated?.skills).toBe(false);
  });

  it("catches a candidate that reorders a list, so the comparator is not a decoration", () => {
    const golden = live();
    const tampered: ReaderResult[] = golden.map((r) =>
      r.readerId === "resume-every-part-stated" ? { ...r, rows: [...r.rows].reverse() } : r,
    );
    const diffs = diffAgainst(golden, tampered);
    expect(diffs.some((d) => d.kind === "order" && d.readerId === "resume-every-part-stated")).toBe(true);
  });

  it("catches a candidate that is one point off, because a feed reorders on one point", () => {
    const golden = live();
    const tampered: ReaderResult[] = golden.map((r) => ({
      ...r,
      rows: r.rows.map((row, i) => (i === 0 && row.score !== null ? { ...row, score: row.score + 1 } : row)),
    }));
    const diffs = diffAgainst(golden, tampered);
    expect(diffs.some((d) => d.kind === "score")).toBe(true);
  });

  it("reports the drift between the live scorer and its frozen copy, as a finding rather than a failure", () => {
    // This cell does NOT assert they agree. It records how far apart they are, because the answer is a fact about the
    // scorer's history that nobody currently knows, and a port judged against the wrong one would be judged wrongly.
    const diffs = diffAgainst(live(), legacy());
    const byKind = diffs.reduce<Record<string, number>>((acc, d) => ({ ...acc, [d.kind]: (acc[d.kind] ?? 0) + 1 }), {});
    // eslint-disable-next-line no-console
    console.log(`[scoring-parity] live vs frozen copy: ${diffs.length} difference(s)`, byKind, diffs.slice(0, 10));
    expect(Array.isArray(diffs)).toBe(true);
  });
});
