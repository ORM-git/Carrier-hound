import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FACT_PLACEHOLDERS, jobFacts } from "../jobFacts";

/**
 * Owner, 12 Dec: the card must always show six facts, 6 of 6, never 5 because one is missing. A missing value reads as
 * an honest placeholder - "Not disclosed" for withheld pay, "Not specified" for an attribute the listing does not state.
 * He rejected "0+ experience" specifically: a zero states a fact we do not have.
 */
describe("six facts, six values", () => {
  it("a listing that states nothing gets six honest placeholders, and no zero", () => {
    const facts = jobFacts({ title: "Associate", type: null, location: null, remote: true, remoteScope: "remote", salary: null, description: "" });
    expect(facts).toEqual({
      location: FACT_PLACEHOLDERS.location,
      jobType: FACT_PLACEHOLDERS.jobType,
      workModel: "Remote",
      level: "Entry Level", // the title states one, so it is a fact, not a placeholder
      experience: FACT_PLACEHOLDERS.experience,
      salary: FACT_PLACEHOLDERS.salary,
    });
    // The exact wording the owner asked for.
    expect(facts.salary).toBe("Not disclosed");
    expect(facts.experience).toBe("Not specified");
    // Never a number for a fact we do not have.
    expect(facts.experience).not.toMatch(/\d/);
  });

  it("states the facts it has and placeholders only the ones it does not", () => {
    const facts = jobFacts({
      title: "Senior Backend Engineer",
      type: "full-time",
      location: "Pune, IN",
      remote: false,
      salary: "₹30L",
      description: "You bring 5+ years of experience in Go.",
    });
    expect(facts).toEqual({
      location: "Pune, IN",
      jobType: "Full-time",
      workModel: "On-site",
      level: "Senior Level",
      experience: "5+ years of experience",
      salary: "₹30L",
    });
  });

  it("a location that only repeats the work model reads as unlisted, not as a second copy", () => {
    const facts = jobFacts({ title: "Designer", location: "Remote", remote: true, remoteScope: "remote" });
    expect(facts.workModel).toBe("Remote");
    expect(facts.location).toBe(FACT_PLACEHOLDERS.location);
    expect(facts.location).not.toBe(facts.workModel);
  });

  it("the wording lives in one registry, not typed at each call site", () => {
    const surfaces = ["src/components/jobs/JobCardContent.tsx", "src/components/jobs/JobDetailView.tsx"];
    for (const file of surfaces) {
      const text = readFileSync(file, "utf8");
      for (const phrase of Object.values(FACT_PLACEHOLDERS)) {
        // Any occurrence, in any quoting: a double-quoted literal, a single-quoted one and bare JSX text are all the
        // same duplication, and a surface that types the wording itself is how the two surfaces drift apart.
        expect(text).not.toContain(phrase);
      }
    }
  });

  it("a stated zero is never a requirement: 0 min years reads as unstated, not \"0+ years exp\"", () => {
    const unstated = jobFacts({ title: "Associate", min_experience_years: 0 });
    expect(unstated.experience).toBe(FACT_PLACEHOLDERS.experience);
    expect(unstated.experience).not.toMatch(/\d/);

    // A real upper bound still states something: a zero lower bound means "no minimum", not "no requirement".
    const bounded = jobFacts({ title: "Engineer", min_experience_years: 0, max_experience_years: 3 });
    expect(bounded.experience).toBe("up to 3 years exp");
  });
});
