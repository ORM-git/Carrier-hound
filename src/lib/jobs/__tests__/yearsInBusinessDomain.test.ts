import { describe, expect, it } from "vitest";
import { seniorityExperience } from "@/lib/jobs/seniorityExperience";

/**
 * "In business" is the employer's age only when it stands alone (27 Dec 2026).
 *
 * The company-history arm reads "in business" as an employer-age idiom, which it is in "20+ years in business and 42
 * schools across 11 states". A domain follows it just as often, and then the years are the role's requirement. Measured
 * on the two corpora: 1 row of the export and 2 of the fixture were blocked by the plain arm, all three stating a
 * requirement in exactly this shape.
 */
describe("a years phrase in business <domain> is a requirement", () => {
  it.each([
    ["5+ years in business operations, strategy and operations, management consulting, or program management", 5],
    ["2+ years in Business Operations, Sales Operations or Revenue Operations supporting sales teams", 2],
    ["3+ years in business development, sales or community outreach in home care", 3],
  ] as const)("%s", (description, expected) => {
    expect(seniorityExperience({ title: "Business Operations Manager", description }).years.min).toBe(expected);
  });
});

describe("the employer's own age still reads as no requirement", () => {
  it("keeps a company that has been in business for 20 years out of the reader's requirement", () => {
    expect(seniorityExperience({ description: "With 20+ years in business and 42 schools across 11 states, we offer stability." }).years.min).toBeNull();
  });
});
