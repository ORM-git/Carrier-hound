import { describe, expect, it } from "vitest";
import { clampMatchScore, displayMatchScore, displayScoreFromRankedRow, remapMatchScore } from "@/lib/matcher/scoring";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";

describe("score display (owner 14 Dec: the score is the number, 0-99, no floor)", () => {
  // Owner, 14 Dec: the piecewise curve and the 50 floor are gone. remapMatchScore is now the clamp it always ended
  // with - the scorer's own total, rounded, in 0-99 - so a weak match prints low instead of being lifted to 50.
  it("is the identity on a score inside the scale", () => {
    for (const raw of [0, 12, 30, 55, 78, 90, 99]) expect(remapMatchScore(raw)).toBe(raw);
  });
  it("clamps outside the scale rather than wrapping or flooring", () => {
    expect(remapMatchScore(-5)).toBe(0);
    expect(remapMatchScore(100)).toBe(99);
    expect(remapMatchScore(140)).toBe(99);
    expect(remapMatchScore(Number.NaN)).toBe(0);
  });
  it("is monotone across the whole range and never leaves 0-99", () => {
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
  it("clampMatchScore is idempotent and floors nothing", () => {
    for (const raw of [0, 3, 12, 30, 55, 78, 90, 100]) {
      const once = clampMatchScore(remapMatchScore(raw));
      expect(clampMatchScore(once)).toBe(once);
    }
    // A 3-point raw score used to print 50. It prints 3 now, which is the point of removing the floor.
    expect(clampMatchScore(3)).toBe(3);
    expect(clampMatchScore(0)).toBe(0);
  });
  it("a server score is only clamped (no second remap); the browser fit fallback is remapped", () => {
    expect(displayMatchScore({ matchScore: remapMatchScore(30) }, null)).toBe(30);
    expect(displayMatchScore({}, { score: 78 })).toBe(78);
    expect(displayMatchScore({}, { score: 0 })).toBe(0);
  });
  it("a title a step above the reader's level is damped toward the base, not to 0", () => {
    // The mid-level seniority damping used to multiply the whole total, so a Staff title erased the row. It now
    // applies above SCORE_BASE: the number drops toward the base without vanishing.
    const row = { id: "a", title: "Staff Backend Engineer", location: "Remote", remote: true, job_type: "full-time", category: "engineering", posted_at: new Date().toISOString() };
    const onLevel = { ...row, id: "b", title: "Backend Engineer" };
    const staff = sharedDisplayScore(row, { roles: ["backend"], experienceLevel: "mid" } as never, false) ?? -1;
    const plain = sharedDisplayScore(onLevel, { roles: ["backend"], experienceLevel: "mid" } as never, false) ?? -1;
    expect(staff).toBeGreaterThan(30);
    expect(staff).toBeLessThan(plain);
  });
});

import { rankJobsByRecommendation } from "@/lib/jobs/recommendations";

describe("service card path (ranker rows carry the RAW score) agrees with sharedDisplayScore", () => {
  const now = Date.UTC(2026, 11, 9);
  const answers = { roles: ["backend engineer"], experienceLevel: "mid", remotePreference: "remote", categories: ["engineering"] } as never;
  const rows = ["Backend Engineer", "Frontend Engineer", "Senior Backend Engineer", "Sales Manager"].map((title, i) => ({
    id: `j${i}`, title, location: "Remote", remote: true, remote_scope: "worldwide", job_type: "full-time", category: "engineering", posted_at: new Date(now - i * 86400000).toISOString(),
  }));
  it("same number for the same row, remapped exactly once", () => {
    const ranked = rankJobsByRecommendation(rows as never, answers, now) as Array<{ id: string; matchScore?: number }>;
    expect(ranked.length).toBeGreaterThan(0);
    for (const r of ranked) {
      const row = rows.find((x) => x.id === r.id)!;
      expect(displayScoreFromRankedRow(r)).toBe(sharedDisplayScore(row, answers, false, now));
      expect(displayScoreFromRankedRow(r)!).toBeGreaterThanOrEqual(30);
    }
  });
  it("a row without a numeric score has no display score", () => {
    expect(displayScoreFromRankedRow({})).toBeNull();
    expect(displayScoreFromRankedRow({ matchScore: Number.NaN })).toBeNull();
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { computeFitDiagnostics, withSharedScore } from "@/lib/matcher/scoring";
import { scoreJobRecommendation } from "@/lib/jobs/recommendations";

describe("dashboard Top Ten shows the same number as feed and detail", () => {
  const now = Date.UTC(2026, 11, 9);
  const answers = { roles: ["backend engineer"], experienceLevel: "mid", remotePreference: "remote", categories: ["engineering"] } as never;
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
