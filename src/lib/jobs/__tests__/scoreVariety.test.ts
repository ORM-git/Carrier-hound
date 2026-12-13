/**
 * Owner report, 13 Dec (Pro session): 50 of 75 cards on a For You page read exactly 67%, across unrelated roles and
 * companies - a Director of Land Development and an Enterprise Account Executive both at 67.
 *
 * 67 is remapMatchScore(55) exactly (55 * 95 / 78 = 66.99), and there is no constant 67 anywhere in the code, so the
 * number is computed, not clamped or defaulted. What produces it is the part table: each part is all-or-nothing
 * (a title either matches a saved role for the full 40 points or earns a token share; location pays 20/12/4/0; level
 * pays 20/14/8/4/2/0), so a page of rows that all match on the same few parts lands on the same sum - and therefore
 * the same displayed percentage.
 *
 * The assertion below is the one that would have caught it the day it appeared. It is marked `fails` on purpose: it
 * is TRUE today that a page of unrelated jobs returns one repeated score, and this test is written to fail. When the
 * scorer grades its parts (the graded-parts work), this test starts passing and vitest reports the `fails` marker as
 * a failure - which is the prompt to turn it into a normal assertion rather than leave it silently green.
 */
import { describe, expect, it } from "vitest";
import { scoreJobRecommendation } from "../recommendations";
import { remapMatchScore } from "@/lib/matcher/scoring";

const NOW = Date.parse("2026-12-13T00:00:00Z");
const answers: any = {
  roles: ["Software Engineer"],
  experienceLevel: "mid",
  remotePreference: "remote",
  employmentTypes: ["full-time"],
  locations: ["India"],
  country: "India",
  countryCode: "IN",
  resumeProfile: { jobTitles: ["Software Engineer"], skills: ["React"], yearsOfExperience: 5 },
};

// Twelve unrelated roles, identical on every part the scorer can see except the title.
const UNRELATED = [
  "Director of Land Development", "Enterprise Account Executive", "Registered Nurse", "Social Media Lead",
  "Product Analyst", "Discovery Operations Analyst", "Commercial Counsel", "Marketing Manager",
  "Staff Accountant", "VP Sales", "Executive Assistant", "Operations Coordinator",
];

const jobs = UNRELATED.map((title, i) => ({
  id: `v${i}`, title, category: "other", location: "Bengaluru, India", remote: false, job_type: "full-time",
  posted_at: new Date(NOW - 3600e3 * (i + 1)).toISOString(), skills: null, description: "Fixture description.",
}));

describe("a page of unrelated jobs must not return one repeated score", () => {
  it.fails("twelve unrelated roles do not all display the same percentage", () => {
    const shown = jobs.map((j) => Math.round(remapMatchScore(scoreJobRecommendation(j as any, answers, NOW).score)));
    expect(new Set(shown).size).toBeGreaterThan(3);
  });

  it("records what they read today, so the defect is visible in the test output rather than in a chat", () => {
    const shown = jobs.map((j) => Math.round(remapMatchScore(scoreJobRecommendation(j as any, answers, NOW).score)));
    // Every row scores the same because every part they can match is all-or-nothing; this line documents the value.
    expect(new Set(shown).size).toBe(1);
  });
});
