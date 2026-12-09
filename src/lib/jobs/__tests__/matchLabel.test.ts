import { describe, expect, it } from "vitest";
import { MATCH_TIER_CARD_LABEL, MATCH_TIER_SENTENCE_LABEL, matchTier } from "../matchLabel";

describe("matchTier", () => {
  it("is one table for every surface: 95 is strong everywhere", () => {
    expect(matchTier(95)).toBe("strong");
    expect(MATCH_TIER_CARD_LABEL.strong).toBe("STRONG MATCH");
    expect(MATCH_TIER_SENTENCE_LABEL.strong).toBe("Strong match");
  });

  it("boundaries: 80 strong, 79 good, 60 good, 59 fair", () => {
    expect(matchTier(80)).toBe("strong");
    expect(matchTier(79)).toBe("good");
    expect(matchTier(60)).toBe("good");
    expect(matchTier(59)).toBe("fair");
    expect(matchTier(0)).toBe("fair");
  });

  it("no score is no label", () => {
    for (const v of [null, undefined, NaN, Infinity]) expect(matchTier(v as any)).toBeNull();
  });
});
