import { describe, expect, it } from "vitest";
import { MATCH_SCORE_FLOOR, ZERO_MATCH_DISPLAY, clampMatchScore, displayMatchScore, displayScoreFromRankedRow, remapMatchScore } from "@/lib/matcher/scoring";
import { sharedDisplayScore, sharedRawScore } from "@/lib/jobs/displayScore";

describe("score display (owner 9 Dec, restored 14 Dec: the curve, floor 50)", () => {
  // Owner, 9 Dec: the shown percentage is a monotone remap of the raw score - raw 0 -> 50, raw 78 -> 95, raw 100 -> 99,
  // linear in between - and every job's shown score has a floor of 50. The 14 Dec formula change deleted the curve; the
  // owner restored it the same day. It is a display rule only: the computed total, the ranking and the breakdown are
  // untouched.
  it("hits the three anchors and stays linear between them", () => {
    expect(remapMatchScore(78)).toBe(95);
    expect(remapMatchScore(100)).toBe(99);
    expect(remapMatchScore(39)).toBeCloseTo(50 + (39 * 45) / 78, 6);
    expect(remapMatchScore(89)).toBeCloseTo(95 + (11 * 4) / 22, 6);
  });
  it("a positive raw score never displays below the 50 floor", () => {
    for (const raw of [0.5, 1, 3, 12, 30, 55, 78]) expect(remapMatchScore(raw)).toBeGreaterThanOrEqual(50);
  });
  it("a computed zero shows the zero floor, not 0", () => {
    // Superseded on 14 Dec by the owner's "zero to nhi rakhna he 30 40 hi dedo": the 13 Dec rule that a genuine zero
    // prints 0 is gone, and an exact zero now returns ZERO_MATCH_DISPLAY. Nothing else on the curve moved.
    expect(remapMatchScore(0)).toBe(ZERO_MATCH_DISPLAY);
    expect(remapMatchScore(-5)).toBe(ZERO_MATCH_DISPLAY);
  });
  it("clamps above the scale and never leaves 0-99", () => {
    expect(remapMatchScore(100)).toBe(99);
    expect(remapMatchScore(140)).toBe(99);
    for (let r = 0; r <= 110; r += 0.5) {
      const v = remapMatchScore(r);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(99);
    }
  });
  it("is monotone across the whole range", () => {
    let prev = -1;
    for (let r = 0; r <= 110; r += 0.5) {
      const v = remapMatchScore(r);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
  it("keeps raw order for different raw scores 0.5 apart in the low range", () => {
    expect(remapMatchScore(20.5)).toBeGreaterThan(remapMatchScore(20));
  });
  it("clampMatchScore is idempotent and bounds only - the curve owns the floor", () => {
    for (const raw of [0, 3, 12, 30, 55, 78, 90, 100]) {
      const once = clampMatchScore(remapMatchScore(raw));
      expect(clampMatchScore(once)).toBe(once);
    }
    // A 3-point raw score prints 50 because the CURVE floors it there, and clamping leaves that alone. Clamping used to
    // lift it too, which meant a zero read 35 on a remapping path and 50 on a clamping one - the same row printing two
    // numbers depending on the surface. The clamp no longer has a floor of its own.
    expect(remapMatchScore(3)).toBeGreaterThanOrEqual(MATCH_SCORE_FLOOR);
    expect(clampMatchScore(3)).toBe(3);
    expect(clampMatchScore(ZERO_MATCH_DISPLAY)).toBe(ZERO_MATCH_DISPLAY);
    expect(clampMatchScore(0)).toBe(0);
  });
  it("a server score is only clamped (no second remap); the browser fit fallback is remapped", () => {
    expect(displayMatchScore({ matchScore: remapMatchScore(30) }, null)).toBe(67);
    expect(displayMatchScore({}, { score: 78 })).toBe(95);
    // The fallback is remapped, so a zero fallback goes through the zero rule like every other path.
    expect(displayMatchScore({}, { score: 0 })).toBe(ZERO_MATCH_DISPLAY);
  });
  it("a title a step above the reader's level is damped toward the base, not to 0", () => {
    // Owner, 14 Dec: the saved-level damping is out of the number, so this is no longer about damping at all. A Staff
    // title earns less than an on-level one because of the SENIORITY part: this resume's own title is senior-level, so a
    // staff-titled job is one step above it and a senior-titled job is on its level. Rewritten the same day the
    // experience part started reading the years a job states: with no stated years on either row that part is unstated
    // on both, and the two rows scored the same, so the fixture now states years and a level rather than relying on a
    // level-derived experience score to tell the titles apart.
    const row = { id: "a", title: "Staff Backend Engineer", location: "Remote", remote: true, job_type: "full-time", category: "engineering", description: "Node.js services. 5+ years of experience.", posted_at: new Date().toISOString() };
    const onLevel = { ...row, id: "b", title: "Senior Backend Engineer" };
    const answers = { roles: ["backend"], experienceLevel: "mid", resumeProfile: { ...RESUME, jobTitles: ["Senior Backend Engineer"] } } as never;
    const staffRaw = sharedRawScore(row, answers, false) ?? -1;
    const plainRaw = sharedRawScore(onLevel, answers, false) ?? -1;
    expect(staffRaw).toBeGreaterThan(0);
    expect(staffRaw).toBeLessThan(plainRaw);
    const staff = sharedDisplayScore(row, answers, false) ?? -1;
    const plain = sharedDisplayScore(onLevel, answers, false) ?? -1;
    expect(staff).toBeGreaterThanOrEqual(50);
    expect(staff).toBeLessThan(plain);
  });
});

describe("service card path (ranker rows carry the RAW score) agrees with sharedDisplayScore", () => {
  const now = Date.UTC(2026, 11, 9);
  const answers = { roles: ["backend engineer"], experienceLevel: "mid", remotePreference: "remote", categories: ["engineering"], resumeProfile: RESUME } as never;
  const rows = ["Backend Engineer", "Frontend Engineer", "Senior Backend Engineer", "Sales Manager"].map((title, i) => ({
    id: `j${i}`, title, location: "Remote", remote: true, remote_scope: "worldwide", job_type: "full-time", category: "engineering", posted_at: new Date(now - i * 86400000).toISOString(),
  }));
  it("same number for the same row, remapped exactly once", () => {
    const ranked = rankJobsByRecommendation(rows as never, answers, now) as Array<{ id: string; matchScore?: number }>;
    expect(ranked.length).toBeGreaterThan(0);
    for (const r of ranked) {
      const row = rows.find((x) => x.id === r.id)!;
      expect(displayScoreFromRankedRow(r)).toBe(sharedDisplayScore(row, answers, false, now));
      expect(displayScoreFromRankedRow(r)!).toBeGreaterThanOrEqual(50);
    }
  });
  it("a row without a numeric score has no display score", () => {
    expect(displayScoreFromRankedRow({})).toBeNull();
    expect(displayScoreFromRankedRow({ matchScore: Number.NaN })).toBeNull();
  });
});

import { rankJobsByRecommendation } from "@/lib/jobs/recommendations";

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { computeFitDiagnostics, withSharedScore } from "@/lib/matcher/scoring";
import { scoreJobRecommendation } from "@/lib/jobs/recommendations";

// Owner, 14 Dec: the score is the parsed resume against the job, so every reader in this file has one. Without it
// sharedRawScore returns null and the remap has nothing to map.
const RESUME = { jobTitles: ["Backend Engineer"], skills: ["Node.js"], preferredRoles: ["Backend Engineer"], yearsOfExperience: 5 };

describe("dashboard Top Ten shows the same number as feed and detail", () => {
  const now = Date.UTC(2026, 11, 9);
  const answers = { roles: ["backend engineer"], experienceLevel: "mid", remotePreference: "remote", categories: ["engineering"], resumeProfile: RESUME } as never;
  const candidate = { skills: ["node"], headline: "Backend Engineer", experience: [], confirmedAt: "2026-12-01T00:00:00Z" } as never;
  const rows = ["Backend Engineer", "Senior Backend Engineer", "Sales Manager"].map((title, i) => ({
    id: `t${i}`, title, location: "Remote", remote: true, remote_scope: "worldwide", job_type: "full-time", category: "engineering", posted_at: new Date(now - i * 86400000).toISOString(),
  }));
  it("remap(raw) through withSharedScore rounds to the shared display score", () => {
    for (const row of rows) {
      const raw = scoreJobRecommendation(row as never, answers, now).score;
      const diag = withSharedScore(computeFitDiagnostics(candidate, { id: row.id, title: row.title, location: "Remote", remote: true, category: "engineering", skills: [], description: "" } as never), remapMatchScore(raw));
      expect(diag.score).toBe(clampMatchScore(sharedDisplayScore(row, answers, true, now)!));
    }
  });
  it("top10 route passes the remapped score to withSharedScore and keeps the raw <= 0 gate", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/jobs/top10/route.ts"), "utf8");
    expect(src).toMatch(/withSharedScore\(computeFitDiagnostics\(candidate, standardizedJob\), remapMatchScore\(shared\.score\)\)/);
    expect(src).toContain("if (shared.score <= 0) return [];");
  });
});
