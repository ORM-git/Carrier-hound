import { describe, expect, it } from "vitest";
import { experienceFact } from "@/lib/jobs/jobFacts";

/**
 * Owner report 9 Dec, mobile detail view: the card printed "0+ years exp" for the Capco job while the
 * detail printed "5 years exp" for the same job. The feed payload has no experience bounds at all, so
 * the card was inventing a number on every card. Unknown must render nothing.
 *
 * The derivation now lives in src/lib/jobs/jobFacts.ts and both surfaces read it (owner, 12 Dec: the card
 * must show the same six facts as the detail). The detail's source comes first: a display string the row
 * carries, then the description text, then the structured bounds.
 */
describe("experience fact (one derivation, both surfaces)", () => {
  it("renders nothing when the job does not say", () => {
    expect(experienceFact({ min_experience_years: null, max_experience_years: null })).toBeNull();
    expect(experienceFact({})).toBeNull();
    expect(experienceFact(null)).toBeNull();
    expect(experienceFact(undefined)).toBeNull();
  });

  it("never falls back to a zero", () => {
    for (const job of [{}, { min_experience_years: null }, { max_experience_years: null }]) {
      const fact = experienceFact(job);
      expect(fact).not.toBe("0+ years exp");
      expect(fact ?? "").not.toContain("0+");
    }
  });

  it("reads the description the way the detail always did", () => {
    // The screenshot's job: the detail said "7+ years exp", the card said nothing.
    expect(experienceFact({ description: "You bring 7+ years of experience in change management." })).toBe("7+ years of experience");
    expect(experienceFact({ description: "We need 5-8 years of experience." })).toBe("5-8 years of experience");
  });

  it("prefers a display string the row already carries", () => {
    expect(experienceFact({ experience: "3 years exp", description: "7+ years of experience" })).toBe("3 years exp");
  });

  it("still reads real bounds when nothing else says", () => {
    expect(experienceFact({ min_experience_years: 5, max_experience_years: 8 })).toBe("5-8 years exp");
    expect(experienceFact({ min_experience_years: 5, max_experience_years: 5 })).toBe("5 years exp");
    expect(experienceFact({ min_experience_years: 5 })).toBe("5+ years exp");
    expect(experienceFact({ max_experience_years: 3 })).toBe("up to 3 years exp");
  });

  it("ignores non-numeric bounds instead of coercing them", () => {
    expect(experienceFact({ min_experience_years: "5", max_experience_years: "8" })).toBeNull();
  });
});
