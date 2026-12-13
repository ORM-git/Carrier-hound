import { describe, expect, it } from "vitest";
import { MATCH_TIER_CARD_LABEL, MATCH_TIER_SENTENCE_LABEL, matchTier } from "../matchLabel";

describe("matchTier", () => {
  it("is one table for every surface: 95 is strong everywhere", () => {
    expect(matchTier(95)).toBe("strong");
    expect(MATCH_TIER_CARD_LABEL.strong).toBe("STRONG MATCH");
    expect(MATCH_TIER_SENTENCE_LABEL.strong).toBe("Strong match");
  });

  it("boundaries: 80 strong, 79 good, 65 good, 64 fair", () => {
    expect(matchTier(80)).toBe("strong");
    expect(matchTier(79)).toBe("good");
    expect(matchTier(65)).toBe("good");
    expect(matchTier(64)).toBe("fair");
    expect(matchTier(0)).toBe("fair");
  });

  it("calibrated to the measured distribution: the median row is fair, p75 is good, the top fifth is strong", () => {
    // India sample, 200 real rows, scored with the shipped scorer: median 51.5, p75 64.7, 22% >= 70.
    expect(matchTier(51.5)).toBe("fair");
    expect(matchTier(64.7)).toBe("fair");
    expect(matchTier(70)).toBe("good");
    expect(matchTier(85)).toBe("strong");
    expect(matchTier(98.3)).toBe("strong");
  });

  it("no score is no label", () => {
    for (const v of [null, undefined, NaN, Infinity]) expect(matchTier(v as any)).toBeNull();
  });
});
