import { describe, it, expect } from "vitest";
import { barsHaveEvidence } from "../prefPartsEvidence";

// Owner report, 10 Dec: a card showed 50% FAIR MATCH above Role 0, Location 0, Level 0, Job type 0, Recency 0. The
// 50 is the 9 Dec floor and stays; the five zeros were a fit that found nothing, and they must not be drawn under it.
describe("barsHaveEvidence", () => {
  it("drops the breakdown when every part is zero", () => {
    expect(barsHaveEvidence([0, 0, 0, 0, 0])).toBe(false);
    expect(barsHaveEvidence([0, null, undefined, 0])).toBe(false);
    expect(barsHaveEvidence([])).toBe(false);
  });

  it("keeps it when any part measured something", () => {
    expect(barsHaveEvidence([0, 0, 0, 80, 0])).toBe(true);
    expect(barsHaveEvidence([100, 100, 100, 80, 0])).toBe(true);
    expect(barsHaveEvidence([0.5])).toBe(true);
  });

  it("ignores values that are not measurements", () => {
    expect(barsHaveEvidence([NaN, null, undefined])).toBe(false);
  });
});
