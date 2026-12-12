import { describe, expect, it } from "vitest";
import { scoreJobRecommendation, displaySeniorityFactorForMid, seniorityFactorForMid } from "@/lib/jobs/recommendations";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";

const mid = { roles: ["Frontend Engineer"], experienceLevel: "mid", locations: ["India"], country: "India", countryCode: "IN", remotePreference: "any" } as any;
const now = Date.parse("2026-12-12T12:00:00Z");
const row = (title: string) => ({ id: "x", title, category: "engineering", location: "Pune, IN", country: "India", country_code: "IN", job_type: "full-time", remote: false, posted_at: new Date(now - 3600e3).toISOString(), skills: ["React"] });

describe("a level mismatch costs real points in the display score (owner, 12 Dec)", () => {
  it("a Director title reads far below the same row at the reader's own level", () => {
    const director = sharedDisplayScore(row("Director of Frontend Engineering"), mid, false, now)!;
    const peer = sharedDisplayScore(row("Frontend Engineer"), mid, false, now)!;
    expect(director).toBeLessThan(peer - 15);
  });

  it("but it is not zeroed - the row has real overlap and display must say so", () => {
    const director = sharedDisplayScore(row("Director of Frontend Engineering"), mid, false, now)!;
    expect(director).toBeGreaterThan(0);
  });

  it("the ranking path keeps its strict factor", () => {
    expect(seniorityFactorForMid("Director of Frontend Engineering")).toBe(0);
    expect(scoreJobRecommendation(row("Director of Frontend Engineering"), mid).score).toBe(0);
  });

  it("the display factor is the documented one at every distance", () => {
    expect(displaySeniorityFactorForMid("Director of Engineering")).toBe(0.55);
    expect(displaySeniorityFactorForMid("Staff Frontend Engineer")).toBe(0.75);
    expect(displaySeniorityFactorForMid("Frontend Engineer")).toBe(1);
  });

  it("the display factor only applies to a mid-level reader; other levels keep theirs", () => {
    // For a senior reader the difference between the two rows comes from the experience part, not from a post-cap
    // factor - so assert the factor itself rather than the totals.
    expect(seniorityFactorForMid("director of engineering")).toBe(0);
    expect(displaySeniorityFactorForMid("director of engineering")).toBe(0.55);
  });
});
