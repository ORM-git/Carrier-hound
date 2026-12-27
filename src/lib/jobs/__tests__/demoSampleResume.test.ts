import { describe, expect, it } from "vitest";
import {
  DEMO_SAMPLE_RESUME,
  demoSampleAnswers,
  isDemoSampleAnswers,
  sampleResumeForCategory,
} from "../demoSampleResume";
import { scoreJobRecommendation, hasResumeSignals } from "../recommendations";

/**
 * The guest demo scores against a fixed sample resume (owner, 14 Dec). These tests pin the two things that make it safe:
 * it is a real resume profile that scores through the same function as a signed-in reader, and it carries nothing that
 * could be mistaken for a visitor's own data.
 */
describe("guest demo sample resume", () => {
  const now = new Date("2026-12-14T12:00:00Z").getTime();
  const CATEGORIES = ["engineering", "devops", "qa-testing", "data", "ai", "marketing", "sales", "design", "product", "finance", "hr", "operations", "healthcare", "customer-support", "legal", "other"];

  it("has a profile for every field the demo can offer, each with its own titles and tools", () => {
    for (const category of CATEGORIES) {
      const profile = sampleResumeForCategory(category);
      expect(profile.jobTitles?.length).toBeGreaterThan(0);
      expect(profile.skills?.length).toBeGreaterThan(3);
    }
    // Distinct fields must not share one widened profile: that would be tuning the demo number.
    expect(sampleResumeForCategory("engineering")).not.toBe(sampleResumeForCategory("marketing"));
    expect(sampleResumeForCategory("marketing")).not.toBe(sampleResumeForCategory("design"));
  });

  it("a profile scores its own field above another field - the honest pairing the demo needs", () => {
    const engineeringJob = { title: "Backend Engineer", category: "engineering", seniority: "mid", description: "TypeScript, Node.js, SQL and AWS." };
    const marketingJob = { title: "Digital Marketing Executive", category: "marketing", seniority: "mid", description: "SEO, paid ads and email campaigns. 3+ years of experience.", skills: ["SEO", "Google Ads", "Email Marketing"] };
    const eng = scoreJobRecommendation(engineeringJob, demoSampleAnswers("engineering"), now);
    const mkt = scoreJobRecommendation(marketingJob, demoSampleAnswers("marketing"), now);
    expect(eng.score).toBeGreaterThan(scoreJobRecommendation(marketingJob, demoSampleAnswers("engineering"), now).score);
    expect(mkt.score).toBeGreaterThan(scoreJobRecommendation(engineeringJob, demoSampleAnswers("marketing"), now).score);
  });

  it("falls back to the general profile for a category no fixture names, rather than to nothing", () => {
    expect(sampleResumeForCategory("something-new")).toBe(DEMO_SAMPLE_RESUME);
    expect(sampleResumeForCategory(null)).toBe(DEMO_SAMPLE_RESUME);
  });

  it("is a usable resume profile: titles, skills and years", () => {
    expect(hasResumeSignals(DEMO_SAMPLE_RESUME)).toBe(true);
    expect(DEMO_SAMPLE_RESUME.jobTitles?.length).toBeGreaterThan(0);
    expect(DEMO_SAMPLE_RESUME.skills?.length).toBeGreaterThan(3);
    expect(typeof DEMO_SAMPLE_RESUME.yearsOfExperience).toBe("number");
  });

  it("carries no personal data: no name, contact details or employer", () => {
    const flat = JSON.stringify(DEMO_SAMPLE_RESUME).toLowerCase();
    for (const forbidden of ["@", "linkedin.com", "http", "resume.pdf", "phone"]) {
      expect(flat).not.toContain(forbidden);
    }
  });

  it("scores through the same scorer as a real reader, and a fitting job scores above a mismatched one", () => {
    const fitting = scoreJobRecommendation(
      { title: "Digital Marketing Executive", category: "marketing", seniority: "mid", description: "SEO, paid ads and email campaigns. 3+ years of experience.", skills: ["SEO", "Google Ads", "Email Marketing"] },
      demoSampleAnswers(),
      now
    );
    const mismatched = scoreJobRecommendation(
      { title: "Staff Backend Engineer", category: "engineering", seniority: "staff", description: "Go, Kubernetes and distributed systems. 8+ years of experience.", skills: ["Go", "Kubernetes", "gRPC"] },
      demoSampleAnswers(),
      now
    );
    expect(fitting.score).toBeGreaterThan(mismatched.score);
    // Both are computed by the one scorer, so both carry its parts. Skills are stated for both (the job has a description);
    // the sample's own titles state no level word, so the seniority part is honestly "not stated" rather than assumed.
    expect(fitting.breakdown.stated.skills).toBe(true);
    expect(mismatched.breakdown.stated.skills).toBe(true);
    expect(fitting.breakdown.stated.seniority).toBe(false);
    // Both jobs state their years as of 14 Dec, because the experience part reads the requirement the job states rather
    // than the midpoint of its level: a description with no years leaves that part unstated, and with the sample's titles
    // stating no level either, the fitting job scored 0 and this test stopped measuring a fit at all.
    expect(fitting.breakdown.stated.experience).toBe(true);
  });

  it("is identifiable, so a caller can never mistake it for a reader's own answers", () => {
    expect(isDemoSampleAnswers(demoSampleAnswers())).toBe(true);
    expect(isDemoSampleAnswers({ resumeProfile: { jobTitles: ["Engineer"] } })).toBe(false);
    expect(isDemoSampleAnswers(null)).toBe(false);
  });

  it("fills no preferences: the score does not read them, and filling them would imply it does", () => {
    const answers = demoSampleAnswers();
    expect(answers.roles).toBeUndefined();
    expect(answers.locations).toBeUndefined();
    expect(answers.experienceLevel).toBeUndefined();
  });
});
