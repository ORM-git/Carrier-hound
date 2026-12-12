import { describe, expect, it } from "vitest";
import { scoreJobRecommendation, NO_FIT_GENERIC_FACTOR } from "@/lib/jobs/recommendations";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";

const answers = { roles: ["Frontend Engineer"], experienceLevel: "senior", categories: ["engineering"], locations: ["India"], country: "India", countryCode: "IN", remotePreference: "any" } as any;
const now = Date.parse("2026-12-12T12:00:00Z");
const row = (over: any) => ({ id: "x", title: "Senior Kalkulator", category: "construction", location: "Berlin, DE", country: "Germany", country_code: "DE", job_type: "full-time", remote: false, posted_at: new Date(now - 3600e3).toISOString(), ...over });
const fit = (r: any) => scoreJobRecommendation(r, answers, now, "display");

describe("a job outside the reader's field cannot read as a middle-of-scale match (owner, 12 Dec)", () => {
  it("the shared 50 becomes 17.5, and the display score reads in the twenties or below", () => {
    const s = fit(row({}));
    expect(s.score).toBeLessThan(30);
    expect(s.score).toBeGreaterThan(0);
    expect(sharedDisplayScore(row({}), answers, false, now)!).toBeLessThan(30);
  });

  it("no-fit rows still differ from each other, so damping is not a new floor", () => {
    const fresh = fit(row({}));
    const stale = fit(row({ posted_at: new Date(now - 40 * 864e5).toISOString() }));
    expect(fresh.score).not.toBe(stale.score);
    expect(fresh.score).toBeGreaterThan(stale.score);
  });

  it("a row that matches the field keeps every point it earned", () => {
    const match = fit(row({ title: "Senior Frontend Engineer", category: "engineering", skills: ["React", "TypeScript"], location: "Pune, IN", country: "India", country_code: "IN" }));
    expect(match.score).toBeGreaterThan(50);
    expect(match.score).toBeGreaterThan(fit(row({})).score + 30);
  });

  it("the factor is the documented one, not an accident of the parts", () => {
    const noFit = fit(row({}));
    const generic = noFit.breakdown.locationScore + noFit.breakdown.experienceScore + noFit.breakdown.jobTypeScore + noFit.breakdown.recencyScore;
    expect(noFit.score).toBeCloseTo(generic * NO_FIT_GENERIC_FACTOR, 5);
  });
});
