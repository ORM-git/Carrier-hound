import { describe, expect, it } from "vitest";
import { cardExperienceFact } from "../JobCardContent";

/**
 * Owner report 9 Dec, mobile detail view: the card printed "0+ years exp" for the Capco job while the
 * detail printed "5 years exp" for the same job. The feed payload has no experience bounds at all, so
 * the card was inventing a number on every card. Unknown must render nothing.
 */
describe("card experience fact", () => {
  it("renders nothing when the job does not say", () => {
    expect(cardExperienceFact({ min_experience_years: null, max_experience_years: null })).toBeNull();
    expect(cardExperienceFact({})).toBeNull();
    expect(cardExperienceFact(null)).toBeNull();
    expect(cardExperienceFact(undefined)).toBeNull();
  });

  it("never falls back to a zero", () => {
    for (const job of [{}, { min_experience_years: null }, { max_experience_years: null }]) {
      const fact = cardExperienceFact(job);
      expect(fact).not.toBe("0+ years exp");
      expect(fact ?? "").not.toContain("0+");
    }
  });

  it("still reads real bounds", () => {
    expect(cardExperienceFact({ min_experience_years: 5, max_experience_years: 8 })).toBe("5-8 years exp");
    expect(cardExperienceFact({ min_experience_years: 5, max_experience_years: 5 })).toBe("5 years exp");
    expect(cardExperienceFact({ min_experience_years: 5 })).toBe("5+ years exp");
    expect(cardExperienceFact({ max_experience_years: 3 })).toBe("up to 3 years exp");
  });

  it("ignores non-numeric values instead of coercing them", () => {
    expect(cardExperienceFact({ min_experience_years: "5", max_experience_years: "8" })).toBeNull();
    expect(cardExperienceFact({ min_experience_years: 0, max_experience_years: 0 })).toBe("0 years exp");
  });
});
