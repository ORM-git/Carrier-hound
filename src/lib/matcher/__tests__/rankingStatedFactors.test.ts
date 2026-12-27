import { describe, expect, it } from "vitest";
import { compareByRecommendedRanking, type RecommendedRankingJobInput } from "../scoring";

/**
 * 27 Dec 2026: the same guard in the browser's comparator, which re-sorts the merged list. At the same value the row
 * that rests on more stated factors comes first; at a different value the number decides, as it always has.
 */
const NOW = Date.UTC(2026, 11, 27);
const job = (id: string, score: number, statedFactors?: number): RecommendedRankingJobInput => ({
  id,
  title: "Software Engineer",
  matchScore: score,
  postedAt: "2026-12-26T00:00:00Z",
  ...(statedFactors === undefined ? {} : { matchBreakdown: { statedFactors } }),
});

describe("the stated-factor guard in the feed comparator", () => {
  it("puts the fully stated row above a thin row at the same number", () => {
    const rows = [job("thin", 68, 1), job("full", 68, 4)];
    expect(rows.sort((a, b) => compareByRecommendedRanking(a, b, null, null, NOW)).map((r) => r.id)).toEqual(["full", "thin"]);
  });

  it("leaves a different number alone", () => {
    const rows = [job("lower-full", 60, 4), job("higher-thin", 68, 1)];
    expect(rows.sort((a, b) => compareByRecommendedRanking(a, b, null, null, NOW)).map((r) => r.id)).toEqual(["higher-thin", "lower-full"]);
  });

  it("keeps the old order when a row carries no breakdown", () => {
    const rows = [job("no-breakdown", 68), job("thin", 68, 1)];
    // No count on either side means no guard: the date then the id decide, exactly as before this change.
    expect(rows.sort((a, b) => compareByRecommendedRanking(a, b, null, null, NOW)).map((r) => r.id)).toEqual(["no-breakdown", "thin"]);
  });
});
