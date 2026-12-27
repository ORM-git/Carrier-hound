// Ordering: exact matches before broader ones, then the printed score inside each tier.
//
// Audit, 13 Dec, signed-in Pro, Design & UX selected: the server returned tier-ordered rows (tier 1 =
// {"relaxations":["job_type"]}, the real category matches; tier 2 = {"relaxations":["role"]}, admitted outside the
// category, x-cm-relaxed: job_type,role). The page then re-sorted the merged list by printed matchScore alone, so an
// engineering row scored 82 landed above five design rows scored 50. No score makes a broader match an exact one.
import { describe, expect, it } from "vitest";
import { compareByRecommendedRanking, recommendedRowTier } from "@/lib/matcher/scoring";

type Row = Parameters<typeof compareByRecommendedRanking>[0];

const row = (id: string, matchScore: number | null, tier?: number): Row => ({
  id,
  title: "Fixture",
  matchScore,
  ...(tier === undefined ? {} : { tierProvenance: { tier, relaxations: tier > 0 ? ["role"] : [] } }),
});

const order = (rows: Row[]) => [...rows].sort((a, b) => compareByRecommendedRanking(a, b, null, null, 1_800_000_000_000)).map((r) => r.id);

describe("the feed orders by tier before score", () => {
  it("a relaxed row with the bigger printed score stays below an exact row", () => {
    expect(order([row("relaxed-82", 82, 2), row("exact-50", 50, 1)])).toEqual(["exact-50", "relaxed-82"]);
  });

  it("inside one tier the higher printed score leads", () => {
    expect(order([row("exact-50", 50, 0), row("exact-71", 71, 0)])).toEqual(["exact-71", "exact-50"]);
  });

  it("a row with no provenance counts as strict", () => {
    expect(recommendedRowTier(row("bare", 50))).toBe(0);
    expect(order([row("relaxed-90", 90, 1), row("bare-50", 50)])).toEqual(["bare-50", "relaxed-90"]);
  });

  it("tier 1 still leads tier 2, whatever the scores", () => {
    expect(order([row("t2-95", 95, 2), row("t1-40", 40, 1)])).toEqual(["t1-40", "t2-95"]);
  });
});
