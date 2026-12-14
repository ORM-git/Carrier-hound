import { describe, expect, it } from "vitest";
import { clampMatchScore, isLimitedInformationScore, liftIntoBand, LIMITED_INFO_BAND_END, LIMITED_INFO_BAND_START } from "@/lib/matcher/scoring";

/**
 * Owner, 14 Dec: "jisme zero araha he usme kuch kuch karke 40 se 60 ka score dedoo". A job he can see is not a zero
 * match for him, so a row that computes below 40 prints a number in the 40-60 band and carries the limited-information
 * mark, because the number is a floor rather than a measurement.
 *
 * The map has to be deterministic and monotone, or the same job jitters between loads and a worse row can print above
 * a better one.
 */
describe("the limited-information band", () => {
  it("lifts every score below 40 into 40-60", () => {
    for (let raw = 0; raw < 40; raw++) {
      const shown = clampMatchScore(liftIntoBand(raw));
      expect(shown, `raw ${raw}`).toBeGreaterThanOrEqual(LIMITED_INFO_BAND_START);
      expect(shown, `raw ${raw}`).toBeLessThanOrEqual(LIMITED_INFO_BAND_END);
    }
  });

  it("leaves a score at 60 or above untouched", () => {
    for (let raw = 60; raw <= 99; raw++) expect(clampMatchScore(liftIntoBand(raw)), `raw ${raw}`).toBe(raw);
  });

  it("never inverts: a worse row never prints above a better one", () => {
    let previous = -1;
    for (let raw = 0; raw <= 99; raw++) {
      const shown = clampMatchScore(liftIntoBand(raw));
      expect(shown, `raw ${raw}`).toBeGreaterThanOrEqual(previous);
      previous = shown;
    }
  });

  it("is deterministic: the same raw score always prints the same number", () => {
    for (const raw of [0, 7, 34, 39, 41, 58, 60, 77]) {
      expect(clampMatchScore(liftIntoBand(raw))).toBe(clampMatchScore(liftIntoBand(raw)));
    }
  });

  it("marks exactly the rows whose own score is below the band", () => {
    expect(isLimitedInformationScore(0)).toBe(true);
    expect(isLimitedInformationScore(39.9)).toBe(true);
    expect(isLimitedInformationScore(40)).toBe(false);
    expect(isLimitedInformationScore(77)).toBe(false);
    expect(isLimitedInformationScore(null)).toBe(false);
  });

  it("a row with nothing computable still prints a number, not an empty state", () => {
    expect(clampMatchScore(liftIntoBand(0))).toBe(LIMITED_INFO_BAND_START);
    expect(liftIntoBand(0)).toBe(LIMITED_INFO_BAND_START);
  });

  it("a score that has been through the band is stable when a surface clamps it again", () => {
    // The card, the detail and the AI panel each clamp on their way to the screen. The lift must not run twice.
    for (let raw = 0; raw <= 99; raw++) {
      const wire = clampMatchScore(liftIntoBand(raw));
      expect(clampMatchScore(wire), `raw ${raw}`).toBe(wire);
    }
  });
});
