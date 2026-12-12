import { describe, expect, it } from "vitest";
import { clampMatchScore, displayMatchScore, displayScoreFromRankedRow, remapMatchScore } from "@/lib/matcher/scoring";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";

describe("score remap (owner 12 Dec: no floor - 0 -> 0, 78 -> 95, 100 -> 99)", () => {
  it("hits the three anchor points, with the bottom at zero instead of a floor", () => {
    // Owner, 12 Dec: "actual score aana chahiye". The 9 Dec curve started at 50, so every row that failed a
    // reject-only gate printed the same 50 and the number said nothing about fit.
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
  it("clampMatchScore is idempotent on a remapped score and floors at 0", () => {
    for (const raw of [0, 12, 30, 55, 78, 90, 100]) {
      const once = clampMatchScore(remapMatchScore(raw));
      expect(clampMatchScore(once)).toBe(once);
    }
    expect(clampMatchScore(3)).toBe(3);
    expect(clampMatchScore(-4)).toBe(0);
  });
  it("a server score is only clamped (no second remap); the browser fit fallback is remapped", () => {
    expect(displayMatchScore({ matchScore: remapMatchScore(30) }, null)).toBe(Math.round(remapMatchScore(30)));
    expect(displayMatchScore({}, { score: 78 })).toBe(95);
    expect(displayMatchScore({}, { score: 0 })).toBe(0);
  });
  it("two rows that fail the same field gate no longer print the same number", () => {
    // The acceptance test for the display-only change. Both rows are off-field, so ranking rejects both with the same
    // zero and the old display printed the same 50 for each. Their fit differs - one is in the reader's country and
    // freshly posted, the other is abroad and older - and the display now says so.
    const answers = { roles: ["backend engineer"], experienceLevel: "mid", categories: ["engineering"], locations: ["India"], country: "India", countryCode: "IN" } as never;
    const posted = new Date(Date.now() - 2 * 864e5).toISOString();
    const older = new Date(Date.now() - 40 * 864e5).toISOString();
    const inCountry = { id: "a", title: "Commercial Counsel", category: "legal", location: "Pune, IN", country_code: "IN", country: "India", job_type: "full-time", posted_at: posted };
    const abroad = { id: "b", title: "Commercial Counsel", category: "legal", location: "Berlin, DE", country_code: "DE", country: "Germany", job_type: "full-time", posted_at: older };

    // Ranking still rejects both: the feed's gates are untouched.
    expect(scoreJobRecommendation(inCountry as never, answers).score).toBe(0);
    expect(scoreJobRecommendation(abroad as never, answers).score).toBe(0);

    const displayIn = sharedDisplayScore(inCountry, answers, false) as number;
    const displayAbroad = sharedDisplayScore(abroad, answers, false) as number;
    expect(displayIn).not.toBe(displayAbroad);
    expect(displayIn).toBeGreaterThan(displayAbroad);
    // Neither is the old floor.
    expect(displayIn).not.toBe(50);
    expect(displayAbroad).not.toBe(50);
  });

  it("a row that matches nothing reads low instead of reading average", () => {
    const answers = { roles: ["backend engineer"], experienceLevel: "mid", categories: ["engineering"], locations: ["India"], country: "India", countryCode: "IN" } as never;
    const nothing = { id: "z", title: "Pastry Chef", category: "hospitality", location: "Berlin, DE", country_code: "DE", country: "Germany", job_type: "part-time", posted_at: new Date(Date.now() - 300 * 864e5).toISOString() };
    const display = sharedDisplayScore(nothing, answers, false) as number;
    // Far below the old 50 floor. What is left is the seniority part alone (the title is mid-level, so that component
    // pays out whatever the field is), which is a stage-two question about weights, not a floor.
    expect(display).toBeLessThan(30);
    expect(display).toBeGreaterThanOrEqual(0);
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
      expect(displayScoreFromRankedRow(r)!).toBeGreaterThanOrEqual(0);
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
      // The dashboard prints the display score, so it has to remap the DISPLAY-mode raw score, which is what
      // sharedDisplayScore uses; ranking's raw is a different question and now a different number for a gated row.
      const raw = scoreJobRecommendation(row as never, answers, now, "display").score;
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
