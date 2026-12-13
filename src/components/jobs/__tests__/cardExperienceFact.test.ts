import { describe, expect, it } from "vitest";
import { experienceFact, jobFacts, UNKNOWN_EXPERIENCE } from "@/lib/jobs/jobFacts";
import { leanProListFields } from "@/lib/jobs/leanList";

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
    expect(experienceFact({ description: "You bring 7+ years of experience in change management." })).toBe("7+ yrs");
    expect(experienceFact({ description: "We need 5-8 years of experience." })).toBe("5-8 yrs");
  });

  it("prefers a display string the row already carries", () => {
    expect(experienceFact({ experience: "3 years exp", description: "7+ years of experience" })).toBe("3 years exp");
  });

  it("still reads real bounds when nothing else says", () => {
    expect(experienceFact({ min_experience_years: 5, max_experience_years: 8 })).toBe("5-8 yrs");
    expect(experienceFact({ min_experience_years: 5, max_experience_years: 5 })).toBe("5 yrs");
    expect(experienceFact({ min_experience_years: 5 })).toBe("5+ yrs");
    expect(experienceFact({ max_experience_years: 3 })).toBe("up to 3 yrs");
  });

  it("ignores non-numeric bounds instead of coercing them", () => {
    expect(experienceFact({ min_experience_years: "5", max_experience_years: "8" })).toBeNull();
  });
});

describe("the fact the surfaces print (owner, 13 Dec)", () => {
  // Owner, 13 Dec (revised the same night, after the live count): the chip still draws, but an absent requirement is
  // not written as a number. "Senior / 0+ years" read as a contradiction, and the honest blank matches location's
  // "Unlisted" and salary's "Not disclosed".
  it("says Not stated, never 0+ years, when the row states no requirement", () => {
    expect(jobFacts({ title: "Product Designer", description: "Design our mobile app." }).experience).toBe(UNKNOWN_EXPERIENCE);
    expect(jobFacts({ title: "Product Designer" }).experience).toBe("Not stated");
  });

  // The other half: a row that does state a requirement prints it, and the level beside it stays its own fact.
  it("prints the requirement a row states, whatever its level says", () => {
    const senior = jobFacts({ title: "Senior Backend Engineer", min_experience_years: 5, max_experience_years: 8 });
    expect(senior.experience).toBe("5-8 yrs");
    expect(senior.level).toBe("Senior");
    const staff = jobFacts({ title: "Staff Platform Engineer", description: "You bring 9+ years of experience." });
    expect(staff.experience).toBe("9+ yrs");
    expect(staff.level).toBe("Staff");
  });

  it("still prints what the row does state", () => {
    expect(jobFacts({ title: "Account Director, Digital Natives", description: "We're seeking someone with experience including: 7+ years selling platform-as-a-service." }).experience)
      .toBe("7+ yrs");
    expect(jobFacts({ title: "Engineer", description: "", experience: "5-8 years exp" }).experience).toBe("5-8 years exp");
  });

  it("a lean list row carries the same string a full row derives from its description", () => {
    const full = {
      title: "Account Director, Digital Natives",
      category: "sales",
      skills: [],
      description: "We're seeking someone with experience including: - 7+ years selling and renewing platform-as-a-service and/or software-as-a-service",
    };
    const lean = leanProListFields(full);
    // The description is gone from the lean row, so the chip can only come from what the server sent with it.
    expect(lean.description).toBe("");
    expect(lean.experience).toBe("7+ yrs");
    expect(jobFacts(lean).experience).toBe(jobFacts(full).experience);
  });
});
