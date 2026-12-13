import { describe, expect, it } from "vitest";
import { clampMatchScore, displayMatchScore, displayScoreFromRankedRow, remapMatchScore } from "@/lib/matcher/scoring";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";

// Owner, 12 Dec: the display floor of 50 is withdrawn, in his words - a job that matches nothing was showing
// "FAIR MATCH 50%". The curve keeps its top (78 -> 95, 100 -> 99) and its bottom now reaches 0, so a number the
// reader sees is a number the scorer computed. This file used to pin the opposite contract (0 -> 50); the anchors
// and the floor are the two lines that changed, and every surface reads this one function.
describe("score remap (owner 12 Dec: 0 -> 0, 78 -> 95, 100 -> 99, no floor)", () => {
  it("hits the three anchor points", () => {
    expect(remapMatchScore(0)).toBe(0);
    expect(remapMatchScore(78)).toBe(95);
    expect(remapMatchScore(100)).toBe(99);
  });

  it("is monotone and never below 0 or above 99", () => {
    let prev = -1;
    for (let r = -5; r <= 110; r += 0.5) {
      const v = remapMatchScore(r);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(99);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });

  it("keeps raw order for different raw scores 0.5 apart in the low range", () => {
    expect(remapMatchScore(20.5)).toBeGreaterThan(remapMatchScore(20));
  });

  it("a raw zero stays zero: no job reads as a match when it matches nothing", () => {
    expect(remapMatchScore(0)).toBe(0);
    expect(remapMatchScore(0.4)).toBeLessThan(5);
  });

  it("clampMatchScore is idempotent on a remapped score and no longer floors at 50", () => {
    for (const raw of [0, 12, 30, 55, 78, 90, 100]) {
      const once = clampMatchScore(remapMatchScore(raw));
      expect(clampMatchScore(once)).toBe(once);
    }
    expect(clampMatchScore(3)).toBe(3);
    expect(clampMatchScore(0)).toBe(0);
  });

  it("a server score is only clamped (no second remap); the browser fit fallback is remapped", () => {
    expect(displayMatchScore({ matchScore: remapMatchScore(30) }, null)).toBe(Math.round(remapMatchScore(30)));
    expect(displayMatchScore({}, { score: 78 })).toBe(95);
    expect(displayMatchScore({}, { score: 0 })).toBe(0);
  });

  it("a seniority hard-zero row shows 0, not 50", () => {
    const row = { id: "a", title: "Senior Backend Engineer", location: "Remote", remote: true, job_type: "full-time", category: "engineering", posted_at: new Date().toISOString() };
    expect(sharedDisplayScore(row, { roles: ["backend"], experienceLevel: "entry" } as never, false)).toBe(0);
  });

  it("displayScoreFromRankedRow passes the raw score through the same curve", () => {
    expect(displayScoreFromRankedRow({ matchScore: 0 })).toBe(0);
    expect(displayScoreFromRankedRow({ matchScore: 78 })).toBe(95);
    expect(displayScoreFromRankedRow({})).toBeNull();
  });
});
