import { describe, expect, it } from "vitest";
import { clampMatchScore, displayMatchScore, displayScoreFromRankedRow, remapMatchScore } from "@/lib/matcher/scoring";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";

describe("score remap (owner 13 Dec: 0 -> 0, 78 -> 95, 100 -> 99, floor 50 above zero)", () => {
  it("hits the three anchor points", () => {
    // Owner, 13 Dec 20:20: a computed zero shows 0. The anchors above it are untouched.
    expect(remapMatchScore(0)).toBe(0);
    expect(remapMatchScore(78)).toBe(95);
    expect(remapMatchScore(100)).toBe(99);
  });
  it("is monotone, shows 0 for a zero raw score, and stays in the 50-99 band above it", () => {
    let prev = -1;
    for (let r = -5; r <= 110; r += 0.5) {
      const v = remapMatchScore(r);
      if (r <= 0) expect(v).toBe(0);
      else expect(v).toBeGreaterThanOrEqual(50);
      expect(v).toBeLessThanOrEqual(99);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
  it("keeps raw order for different raw scores 0.5 apart in the low range", () => {
    expect(remapMatchScore(20.5)).toBeGreaterThan(remapMatchScore(20));
  });
  it("clampMatchScore is idempotent on a remapped score, floors a positive score at 50 and leaves 0 alone", () => {
    for (const raw of [0, 12, 30, 55, 78, 90, 100]) {
      const once = clampMatchScore(remapMatchScore(raw));
      expect(clampMatchScore(once)).toBe(once);
    }
    expect(clampMatchScore(3)).toBe(50);
    expect(clampMatchScore(0)).toBe(0);
  });
  it("a server score is only clamped (no second remap); the browser fit fallback is remapped", () => {
    expect(displayMatchScore({ matchScore: remapMatchScore(30) }, null)).toBe(Math.round(remapMatchScore(30)));
    expect(displayMatchScore({}, { score: 78 })).toBe(95);
    // A zero fit is a zero fit: the fallback is remapped, and the remap no longer lifts 0 to the floor.
    expect(displayMatchScore({}, { score: 0 })).toBe(0);
  });
  it("a seniority hard-zero row shows 0, not 50", () => {
    const row = { id: "a", title: "Senior Backend Engineer", location: "Remote", remote: true, job_type: "full-time", category: "engineering", posted_at: new Date().toISOString() };
    expect(sharedDisplayScore(row, { roles: ["backend"], experienceLevel: "entry" } as never, false)).toBe(0);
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
      expect(displayScoreFromRankedRow(r)!).toBeGreaterThanOrEqual(50);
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
