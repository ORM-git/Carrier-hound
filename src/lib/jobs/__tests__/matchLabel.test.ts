import { describe, expect, it } from "vitest";
import { MATCH_TIER_CARD_LABEL, MATCH_TIER_SENTENCE_LABEL, matchTier } from "../matchLabel";

describe("matchTier", () => {
  it("is one table for every surface: 95 is strong everywhere", () => {
    expect(matchTier(95)).toBe("strong");
    expect(MATCH_TIER_CARD_LABEL.strong).toBe("STRONG MATCH");
    expect(MATCH_TIER_SENTENCE_LABEL.strong).toBe("Strong match");
  });

  it("boundaries: 85 strong, 84 good, 70 good, 69 fair", () => {
    expect(matchTier(85)).toBe("strong");
    expect(matchTier(84)).toBe("good");
    expect(matchTier(70)).toBe("good");
    expect(matchTier(69)).toBe("fair");
    expect(matchTier(0)).toBe("fair");
  });

  it("matches the Jobright observations the cutoffs were fitted to", () => {
    // Their observed cards: 88/91/95 STRONG, 73/77/78/81/82 GOOD, 69 FAIR.
    expect(matchTier(88)).toBe("strong");
    expect(matchTier(82)).toBe("good");
    expect(matchTier(73)).toBe("good");
    expect(matchTier(69)).toBe("fair");
  });

  it("no score is no label", () => {
    for (const v of [null, undefined, NaN, Infinity]) expect(matchTier(v as any)).toBeNull();
  });
});
