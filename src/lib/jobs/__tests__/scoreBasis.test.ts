import { describe, expect, it } from "vitest";
import { scoreBasisOf } from "@/lib/jobs/scoreBasis";

/**
 * Owner, 13 Dec: the card never prints 0, so the wire has to say which kind of nothing a row carries - a real
 * calculation that came out zero, or no calculation at all.
 */
describe("what a row's score is", () => {
  it("names a real score", () => {
    expect(scoreBasisOf(74)).toBe("computed");
    expect(scoreBasisOf(0.01)).toBe("computed");
  });

  it("names a calculation that came out exactly zero", () => {
    expect(scoreBasisOf(0)).toBe("computed-zero");
  });

  it("names a row nobody scored", () => {
    expect(scoreBasisOf(null)).toBe("not-computed");
    expect(scoreBasisOf(undefined)).toBe("not-computed");
    expect(scoreBasisOf(Number.NaN)).toBe("not-computed");
  });
});
