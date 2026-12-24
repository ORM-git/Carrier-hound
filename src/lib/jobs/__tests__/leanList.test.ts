import { describe, expect, it } from "vitest";
import { experienceBucketsFor, experienceTextMatches, jobMatchesExperience, leanProListFields, statedYearsRange } from "@/lib/jobs/leanList";

/**
 * The Experience bands are a question about YEARS (24 Dec 2026).
 *
 * Until this change the answer was a keyword test on the row's text, and the 3-5 band ended `|| !t.includes("senior")`:
 * every row whose text did not say "senior" matched it, including rows that stated no years at all. Measured on the
 * owner's screen: a 3-5 pick returned an 8+ card and a 10+ card side by side. A row that states no years belongs to no
 * band; the bands get smaller as a result, and that is the honest shape until the years are filled in.
 */
describe("lean Pro list helpers", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    title: "Engineer",
    description: "",
    skills: [] as string[],
    ...over,
  });

  it("a row stating 8+ years does not satisfy the 3-5 band", () => {
    const eight = row({ description: "We need 8+ years of experience building platforms." });
    expect(jobMatchesExperience(eight, "3-5 Years")).toBe(false);
    expect(jobMatchesExperience(eight, "8+ Years")).toBe(true);
  });

  it("a row stating 3 years does satisfy the 3-5 band", () => {
    const three = row({ description: "3 years of experience in backend engineering required." });
    expect(statedYearsRange(three)).not.toBeNull();
    expect(jobMatchesExperience(three, "3-5 Years")).toBe(true);
  });

  it("a row with no years value satisfies no band at all", () => {
    const none = row({ title: "Senior Engineer", description: "Great team, exciting product." });
    for (const band of ["1-3 Years", "3-5 Years", "5+ Years", "8+ Years"]) {
      expect(jobMatchesExperience(none, band)).toBe(false);
    }
    // The one value that is not a band stays a no-op.
    expect(jobMatchesExperience(none, "All Experience")).toBe(true);
  });

  it("a row stating 1-3 years does not satisfy 5+", () => {
    const early = row({ description: "1-3 years of experience; junior engineers welcome." });
    expect(jobMatchesExperience(early, "5+ Years")).toBe(false);
    expect(jobMatchesExperience(early, "1-3 Years")).toBe(true);
  });

  it("lean rows use the server-derived buckets, and an empty bucket list matches no band", () => {
    const full = row({ description: "Senior with 5+ years of experience." });
    const lean = { title: "Engineer", ...leanProListFields(full) };
    for (const b of ["1-3 Years", "3-5 Years", "5+ Years", "8+ Years"]) expect(jobMatchesExperience(lean, b)).toBe(jobMatchesExperience(full, b));
    expect(jobMatchesExperience({ title: "X", lean: true, experienceBuckets: [] }, "3-5 Years")).toBe(false);
    // A value that is not a band never filters, lean or not.
    expect(jobMatchesExperience({ title: "X", lean: true, experienceBuckets: [] }, "weird")).toBe(true);
  });

  it("the buckets are derived from years, so a row with no years has none", () => {
    expect(experienceBucketsFor(row({ description: "Senior with 5+ years of experience." }))).toContain("5+ Years");
    expect(experienceBucketsFor(row({ description: "No numbers here." }))).toEqual([]);
  });

  it("the text rule no longer treats the absence of 'senior' as 3-5 years", () => {
    expect(experienceTextMatches("3-5 Years", "Platform engineer")).toBe(false);
    expect(experienceTextMatches("3-5 Years", "Mid level, 3-5 years")).toBe(true);
    expect(experienceTextMatches("anything else", "x")).toBe(true);
  });
});
