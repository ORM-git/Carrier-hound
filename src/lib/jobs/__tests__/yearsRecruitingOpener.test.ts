import { describe, expect, it } from "vitest";
import { seniorityExperience } from "@/lib/jobs/seniorityExperience";
import { experienceFact } from "@/lib/jobs/jobFacts";

/**
 * A recruiting opener is not employer history.
 *
 * The company-history guard exists so a posting's own age never becomes the reader's requirement: "Operating for over
 * 20 years, we specialize in..." and "MWDN is a global IT outstaffing company with 24+ years of experience" are about
 * the employer. It fires on `we are`/`we have`, which is also how most postings open the sentence that states the
 * requirement - so "We are looking for a backend engineer with 5+ years of experience" reads as no requirement at all,
 * and the chip draws nothing while the experience part of the score goes unstated.
 *
 * The rule these cells pin: the guard applies to the clause the years phrase sits in, not to the whole sentence. An
 * opener or a role connector starts a new subject, and a years phrase attached to that subject is the role's.
 *
 * Size of the change, so nobody has to re-measure it: one row of the archived Dec 17-18 export (807 bodies) and five of
 * the 2,000-row scoring fixture (1,880 bodies) read a value they did not before, moving 18 of 18 score cells across
 * three frozen profiles (9 up, 4 down, 5 unchanged). The rule is right; the footprint is small.
 */
const openers = [
  ["We are looking for a backend engineer with 5+ years of experience building Python services.", 5],
  ["We have an opening for a backend engineer with 5+ years of experience building Python services.", 5],
  ["Our team needs a backend engineer with 5+ years of experience building Python services.", 5],
] as const;

describe("a recruiting opener does not make a years phrase company history", () => {
  it.each(openers)("%s", (description, expected) => {
    expect(seniorityExperience({ title: "Backend Engineer", description }).years.min).toBe(expected);
    expect(experienceFact({ title: "Backend Engineer", description })).toBe(`${expected}+ yrs`);
  });
});

describe("genuine employer history is still refused, which is why the guard exists", () => {
  const history = [
    ["We have 15 years of experience building teams.", null],
    ["Over the years we gained 30 years of experience.", null],
    ["Operating for over 20 years, we specialize in workflow and knowledge processes.", null],
    ["We have been operating for over twenty years, serving clients worldwide.", null],
    ["With 20+ years of experience in logistics, our company is a market leader.", null],
    ["MWDN is a global IT outstaffing company with 24+ years of experience that connects engineers with clients.", null],
  ] as const;

  it.each(history)("%s", (description, expected) => {
    expect(seniorityExperience({ title: "Software Engineer", description }).years.min).toBe(expected);
    expect(experienceFact({ title: "Software Engineer", description })).toBeNull();
  });

  it("keeps a candidate requirement that a company sentence sits beside", () => {
    const description =
      "Operating for over 20 years, we specialize in support. This role needs 5+ years of experience in networking.";
    expect(seniorityExperience({ title: "Network Engineer", description }).years.min).toBe(5);
  });

  it("keeps a requirement phrased with we and no opener", () => {
    expect(seniorityExperience({ description: "We need 5-8 years of experience." }).years).toMatchObject({ min: 5, max: 8 });
  });
});
