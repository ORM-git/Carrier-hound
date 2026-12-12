import { describe, expect, it } from "vitest";
import { freeScoreCarriesNoInformation, MIN_CARDS_FOR_SPREAD } from "@/lib/matcher/freeScoreSpread";

// Bug 11: the Free feed showed 67% or 59% on every card.
describe("freeScoreCarriesNoInformation", () => {
  it("two values across a full page is not a score", () => {
    const page = Array.from({ length: 75 }, (_, i) => (i % 2 === 0 ? 67 : 59));
    expect(freeScoreCarriesNoInformation(page)).toBe(true);
  });

  it("a single repeated value is not a score", () => {
    expect(freeScoreCarriesNoInformation(Array.from({ length: 30 }, () => 67))).toBe(true);
  });

  it("a spread of values is a score and is kept", () => {
    const page = [41, 55, 58, 62, 67, 71, 74, 78, 83, 91, 64, 69];
    expect(freeScoreCarriesNoInformation(page)).toBe(false);
  });

  it("a short page is never suppressed, because two values there can be honest", () => {
    expect(freeScoreCarriesNoInformation([67, 59, 67])).toBe(false);
    expect(MIN_CARDS_FOR_SPREAD).toBe(10);
  });

  it("cards with no score do not count towards the page", () => {
    const page = [...Array.from({ length: 9 }, (_, i) => (i % 2 ? 67 : 59)), null, null];
    expect(freeScoreCarriesNoInformation(page)).toBe(false);
  });

  it("an empty page says nothing", () => {
    expect(freeScoreCarriesNoInformation([])).toBe(false);
    expect(freeScoreCarriesNoInformation([null, undefined])).toBe(false);
  });
});
