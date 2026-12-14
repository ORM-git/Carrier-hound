import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import corpusJson from "../__fixtures__/golden-score-corpus.json";
import { computeGolden, diffGolden, goldenAnswers, goldenGate, type GoldenCorpus } from "../goldenScoreCorpus";
import { scoreJobRecommendation } from "@/lib/jobs/recommendations";
import { computeFitDiagnostics, MATCH_SCORE_VERSION } from "@/lib/matcher/scoring";

const corpus = corpusJson as unknown as GoldenCorpus;

describe("row 75: golden score corpus", () => {
  const actual = computeGolden(corpus);

  it("scores and labels match the golden file unless MATCH_SCORE_VERSION was bumped", () => {
    const gate = goldenGate(corpus.scoreVersion, MATCH_SCORE_VERSION, diffGolden(corpus.expected, actual));
    if (!gate.ok) throw new Error(gate.message); // readable: one line per (job x profile) with old -> new
  });

  it("corpus is big enough and spans every label", () => {
    expect(corpus.expected).toHaveLength(corpus.jobs.length * corpus.profiles.length);
    expect(corpus.expected.length).toBeGreaterThanOrEqual(48);
    expect(new Set(corpus.expected.map((r) => r.label))).toEqual(new Set(["high", "good", "moderate", "low"]));
  });

  it("is deterministic (fixed instant, no clock): two runs are equal", () => {
    expect(computeGolden(corpus)).toEqual(actual);
  });
});

describe("row 75: mutation tests (a 1-point change must be caught)", () => {
  const target = corpus.expected.find((r) => r.score > 0 && r.score < 99)!;
  it("scorer +1 on a single (job, profile) fails the gate with a readable line", () => {
    const plusOne: typeof scoreJobRecommendation = (j, a, n) => {
      const r = scoreJobRecommendation(j, a, n);
      // The corpus profiles carry their resume as a CandidateProfile, so the answers the scorer sees are the mapped
      // ones - compare against the same object the harness builds, not the raw fixture row.
      const targetAnswers = goldenAnswers(corpus.profiles.find((p) => p.key === target.profile)!, Date.parse(corpus.now));
      return (j as { id?: string }).id === target.job && a === targetAnswers ? { ...r, score: r.score + 1 } : r;
    };
    const diff = diffGolden(corpus.expected, computeGolden(corpus, plusOne));
    expect(diff).toHaveLength(1);
    expect(diff[0]).toContain(`${target.job} x ${target.profile}: score ${target.score} -> ${target.score + 1}`);
    const gate = goldenGate(corpus.scoreVersion, corpus.scoreVersion, diff);
    expect(gate.ok).toBe(false);
    expect(gate.message).toContain("without a MATCH_SCORE_VERSION bump (1 pairs)");
  });
  it("scorer +1 everywhere: every pair reported", () => {
    const all: typeof scoreJobRecommendation = (j, a, n) => { const r = scoreJobRecommendation(j, a, n); return { ...r, score: r.score + 1 }; };
    expect(diffGolden(corpus.expected, computeGolden(corpus, all))).toHaveLength(corpus.expected.length);
  });
  it("fit score -1 and a label-only change are caught", () => {
    const fitMinus: typeof computeFitDiagnostics = (c, j) => { const r = computeFitDiagnostics(c, j); return { ...r, score: r.score - 1 }; };
    expect(diffGolden(corpus.expected, computeGolden(corpus, undefined, fitMinus)).every((l) => l.includes("fitScore"))).toBe(true);
    const relabel = corpus.expected.map((r, i) => (i === 0 ? { ...r, label: r.label === "low" ? "good" : "low" } : r));
    expect(diffGolden(relabel, computeGolden(corpus))[0]).toMatch(/: label (low|good) -> /);
  });
  it("missing and extra pairs are drift too", () => {
    expect(diffGolden(corpus.expected.slice(1), computeGolden(corpus))).toEqual([`${corpus.expected[0].job} x ${corpus.expected[0].profile}: not in the golden file`]);
    expect(diffGolden(corpus.expected, computeGolden(corpus).slice(1))[0]).toContain("missing from current run");
  });
  it("gate: a bump excuses drift; a golden file ahead of the code never passes", () => {
    expect(goldenGate(1, 2, ["x"]).ok).toBe(true);
    expect(goldenGate(2, 1, []).ok).toBe(false);
    expect(goldenGate(1, 1, []).ok).toBe(true);
  });
});

describe("row 75: offline only", () => {
  it("no app code imports the corpus", () => {
    for (const p of ["src/lib/jobs/recommendations.ts", "src/lib/matcher/scoring.ts", "src/app/api/jobs/recommended/route.ts"]) {
      expect(readFileSync(p, "utf8")).not.toContain("goldenScoreCorpus");
    }
  });
});
