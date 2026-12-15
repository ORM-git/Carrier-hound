import { describe, expect, it } from "vitest";
import { MATCH_TIER_CARD_LABEL, MATCH_TIER_SENTENCE_LABEL, matchTier } from "../matchLabel";

describe("matchTier", () => {
  it("is one table for every surface: 95 is strong everywhere", () => {
    expect(matchTier(95)).toBe("strong");
    expect(MATCH_TIER_CARD_LABEL.strong).toBe("STRONG MATCH");
    expect(MATCH_TIER_SENTENCE_LABEL.strong).toBe("Strong match");
  });

  // Re-derived for MATCH_SCORE_VERSION 13 (owner, 15 Dec): the cutoffs moved to 74 / 64 by the same percentile method
  // as the grade table, so the card mix on the corpus is unchanged (strong 3, good 5, fair 44).
  it("boundaries: 74 strong, 73 good, 64 good, 63 fair", () => {
    expect(matchTier(74)).toBe("strong");
    expect(matchTier(73)).toBe("good");
    expect(matchTier(64)).toBe("good");
    expect(matchTier(63)).toBe("fair");
    expect(matchTier(0)).toBe("fair");
  });

  it("sits on the 50-99 band the display curve produces", () => {
    // The 14 Dec 85/70 pair was cut against a raw 0-99 display. With the 9 Dec curve restored the shown number is back
    // in the 50-99 band, so the ladder is the one calibrated on it: an exact-role match (raw 78 -> 95) is strong, a
    // partial one (raw 54 -> 81) is strong too, and the 50 floor plus a little is good, not strong.
    expect(matchTier(95)).toBe("strong");
    expect(matchTier(81)).toBe("strong");
    expect(matchTier(70)).toBe("good");
    expect(matchTier(64)).toBe("good");
    expect(matchTier(50)).toBe("fair");
  });

  it("no score is no label", () => {
    for (const v of [null, undefined, NaN, Infinity]) expect(matchTier(v as any)).toBeNull();
  });
});
