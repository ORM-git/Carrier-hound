import { describe, expect, it } from "vitest";
import { FACTOR_KEYS, statedFactorCount, statedFactorsLine, statedFactorsPhrase } from "../shareKeys";

/**
 * 27 Dec 2026: the card prints how many of the four factors the job actually stated, beside the number it already
 * prints. These cells pin the count itself and the two renderings, because the card, the detail and the API all read
 * them - the drift this module exists to prevent is one surface counting a part the others do not.
 */
describe("stated factors", () => {
  it("counts the four score factors and never the role share", () => {
    expect(FACTOR_KEYS).toEqual(["skills", "experience", "seniority", "industry"]);
    expect(statedFactorCount()).toBe(4);
    expect(statedFactorCount({})).toBe(4);
    expect(statedFactorCount({ role: true } as never)).toBe(4);
    expect(statedFactorCount({ skills: true })).toBe(3);
    expect(statedFactorCount({ skills: true, industry: true })).toBe(2);
    expect(statedFactorCount({ skills: true, experience: true, seniority: true, industry: true })).toBe(0);
  });

  it("reads a full set of four and a single stated factor", () => {
    expect(statedFactorCount({})).toBe(4);
    expect(statedFactorCount({ experience: true, seniority: true, industry: true })).toBe(1);
  });

  it("renders the count and the line the parent asked for", () => {
    expect(statedFactorsPhrase(2)).toBe("2 of 4 factors");
    expect(statedFactorsPhrase(0)).toBe("0 of 4 factors");
    expect(statedFactorsLine(68, 2)).toBe("68 · 2 of 4 factors");
  });
});
