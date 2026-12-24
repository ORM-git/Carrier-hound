import { describe, expect, it } from "vitest";
import { experienceFact, jobFacts } from "../jobFacts";

/**
 * QA 14 Dec, live Pro account: the same job read "0+ years" on its search card and "20 yrs" on its
 * detail page. The detail derived the chip from the posting text with a regex that took the first
 * "N years" anywhere in it, and this posting opens by describing the company: "Operating for over 20
 * years, we specialize in...". The company's age became the reader's requirement.
 *
 * The chip now reads years through seniorityExperience, the extractor ingest already uses: a years
 * claim counts only when the sentence is about the candidate. When the posting says nothing, the chip
 * falls back to the stored bounds and then to the existing "0+ years" stand-in - understating, never
 * inventing.
 */
const ANOVIA =
  "Anovia (formerly Innovatia Technical Services) is an industry-leading technology outsourcing support " +
  "provider with expertise in the telecommunications industry. Operating for over 20 years, we specialize " +
  "in workflow and knowledge processes, as well as technical support, helpdesk, and multilingual support " +
  "services. With over 200 professional experts across the globe, we service some of the world's most " +
  "successful Fortune 500 and Fortune 1000 companies. " +
  "SUMMARY: The Level 2 NOC Network & System Engineer provides network monitoring, troubleshooting, and " +
  "operational support for customer environments. This role requires an experienced networking professional.";

describe("experience chip never reads the employer's age as a requirement", () => {
  it("draws nothing for the Anovia posting whose blurb says 'Operating for over 20 years'", () => {
    expect(experienceFact({ title: "L2 NOC Network Engineer", description: ANOVIA })).toBeNull();
  });

  it("draws nothing for the same posting even though the old regex found '20 years' in it", () => {
    // The exact sentence that produced "20 yrs" on the detail page.
    expect(ANOVIA).toContain("Operating for over 20 years");
    expect(experienceFact({ description: "Operating for over 20 years, we specialize in support." })).toBeNull();
  });

  it("still reads a real requirement: a range with the experience word", () => {
    expect(experienceFact({ description: "You bring 3-5 years of experience in payments." })).toBe("3-5 yrs");
  });

  it("still reads a real requirement: an open bound", () => {
    expect(experienceFact({ description: "5+ years experience required." })).toBe("5+ yrs");
  });

  it("still reads a real requirement: a plain 'N years of experience'", () => {
    expect(experienceFact({ description: "Minimum 5 years of experience in backend engineering." })).toBe("5+ yrs");
    expect(experienceFact({ description: "5 years of experience required." })).toBe("5 yrs");
  });

  it("keeps a candidate requirement that is phrased with 'we'", () => {
    // The regression guard: 'we' alone must not mark a sentence as company history.
    expect(experienceFact({ description: "We need 5-8 years of experience." })).toBe("5-8 yrs");
  });

  it("reads the requirement sentence that follows a company-history sentence", () => {
    expect(
      experienceFact({
        description:
          "Operating for over 20 years, we specialize in support. This role needs 5+ years of experience in networking.",
      })
    ).toBe("5+ yrs");
  });

  it("falls back to the stored bounds when the posting states nothing", () => {
    expect(experienceFact({ description: ANOVIA, min_experience_years: 3, max_experience_years: null })).toBe("3+ yrs");
  });

  it("leaves the stand-in to jobFacts when nothing states years", () => {
    // experienceFact returns null; jobFacts renders UNKNOWN_EXPERIENCE, which is now "Unlisted" (main, 23 Dec 2026).
    expect(experienceFact({ description: ANOVIA })).toBeNull();
    // The rendered fact, from the same row: a silent posting reads as unlisted, never as a requirement of zero.
    // A live audit found "0+ years" on 346 of 346 cards, which is this default and not a reading of the postings.
    expect(jobFacts({ description: ANOVIA, location: "Remote", title: "Staff Software Engineer" } as any).experience).toBe("Unlisted");
  });
});
