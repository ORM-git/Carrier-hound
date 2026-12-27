/**
 * The number the feed prints is composed in recommendations.ts (99 x the weighted mix of skills, experience, seniority
 * and industry), not by the fit diagnostics. Owner, 15 Dec: two different rows must produce two different numbers, and a
 * row cannot sit at the ceiling just for matching a title. These pin the composition itself, so the next reweighting
 * cannot quietly reintroduce the flat spots this change removed.
 */
import { describe, expect, it } from "vitest";
import { scoreJobRecommendation, SCORE_PART_WEIGHTS, STRIPPED_PART_CREDIT } from "@/lib/jobs/recommendations";
import { remapMatchScore } from "@/lib/matcher/scoring";

const NOW = Date.parse("2026-12-15T02:00:00.000Z");
const posted = new Date(NOW - 5 * 3600e3).toISOString();

const answers: any = {
  roles: ["Backend Engineer"],
  experienceLevel: "mid",
  locations: ["Bengaluru, India"],
  employmentTypes: [],
  categories: ["engineering"],
  country: "India",
  countryCode: "IN",
  resumeProfile: {
    jobTitles: ["Senior Backend Engineer"],
    preferredRoles: ["Backend Engineer"],
    skills: ["Node.js", "PostgreSQL", "TypeScript", "Docker", "AWS", "Redis", "GraphQL", "Kafka"],
    yearsOfExperience: 7,
  },
};

const row = (over: Record<string, unknown> = {}) => ({
  id: "j", title: "Backend Engineer", company: "Acme", location: "Bengaluru, India", country: "IN",
  remote: false, category: "engineering", job_type: "full-time", salary: "", posted_at: posted,
  experience: "0+ years", description: "", skills: ["Node.js", "PostgreSQL", "TypeScript", "Docker"],
  ...over,
}) as any;

const raw = (r: any, opts?: { paidInputsStripped?: boolean }) => scoreJobRecommendation(r, answers, NOW, opts).score;
const stripped = (r: any) => ({ ...r, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined });

describe("recommended-route composition (owner, 15 Dec)", () => {
  it("gives two rows that differ only in skills coverage two different numbers", () => {
    const all = raw(row({ skills: ["Node.js", "PostgreSQL", "TypeScript", "Docker"] }));
    const half = raw(row({ skills: ["Node.js", "PostgreSQL", "Rust", "Scala"] }));
    const none = raw(row({ skills: ["Rust", "Scala", "Haskell", "Elixir"] }));
    expect(all).toBeGreaterThan(half);
    expect(half).toBeGreaterThan(none);
    // Not one point apart by rounding: the parts are continuous now.
    expect(all - half).toBeGreaterThan(1);
  });

  it("cannot reach the ceiling on the parts a Free plan is allowed to see", () => {
    const best = row({ title: "Senior Backend Engineer", skills: ["Node.js", "PostgreSQL", "TypeScript", "Docker"], experience: "0+ years" });
    const pro = raw(best);
    const free = raw(stripped(best), { paidInputsStripped: true });
    expect(pro).toBeGreaterThan(free);
    // The ceiling a Free row can reach: the weight it cannot see is credited at half, so 99 is out of reach by design.
    expect(free).toBeLessThanOrEqual(99 * (1 - SCORE_PART_WEIGHTS.skills * (1 - STRIPPED_PART_CREDIT)) + 0.001);
    expect(remapMatchScore(free)).toBeLessThan(90);
  });

  it("does not print 99 for a posting that lists no skills, however well the rest lines up", () => {
    const silent = raw(row({ skills: [], description: "" }));
    expect(silent).toBeLessThan(99);
    expect(remapMatchScore(silent)).toBeLessThan(99);
  });

  it("still lands a row that shares nothing with the resume on the zero floor", () => {
    // Owner, 14 Dec: an exact zero prints ZERO_MATCH_DISPLAY (35), not the 50 band floor. The point of this test is that
    // the half credit for unmeasured parts cannot lift a row whose measurable parts all fail.
    const nothing = raw(row({ title: "Commercial Counsel", skills: ["Contract Law", "Litigation"], category: "other", experience: undefined }));
    expect(nothing).toBe(0);
    expect(remapMatchScore(nothing)).toBe(35);
  });

  it("weighs skills above the parts a title alone satisfies", () => {
    expect(SCORE_PART_WEIGHTS.skills).toBeGreaterThan(SCORE_PART_WEIGHTS.experience + SCORE_PART_WEIGHTS.seniority);
    expect(SCORE_PART_WEIGHTS.skills).toBeGreaterThan(SCORE_PART_WEIGHTS.industry);
  });
});
