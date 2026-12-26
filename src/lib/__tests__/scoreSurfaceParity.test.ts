import { describe, expect, it } from "vitest";
import { MATCH_SCORE_FLOOR, ZERO_MATCH_DISPLAY, clampMatchScore, displayMatchScore, displayScoreFromRankedRow, displaySumScore, remapMatchScore } from "@/lib/matcher/scoring";
import { sharedDisplayBreakdown, sharedDisplayScore, sharedRawScore } from "@/lib/jobs/displayScore";

describe("score display (owner 9 Dec, restored 14 Dec: the curve, floor 50)", () => {
  // Owner, 9 Dec: the shown percentage is a monotone remap of the raw score with a floor of 50, and nothing displays
  // below it. Owner, 15 Dec: the anchors moved. The band now starts where a row that matches NOTHING lands - raw 30,
  // which is what location, recency and salary are worth between them - instead of at raw 0, so a nothing-match reads
  // 50 and only real fit climbs toward 99. Raw 100 still reads 99. It is a display rule only: the computed total, the
  // ranking and the breakdown are untouched.
  it("hits the anchors and stays linear between them", () => {
    expect(remapMatchScore(30)).toBe(50); // the anchor: no fit, but fresh, salaried and in-country
    expect(remapMatchScore(100)).toBe(99);
    expect(remapMatchScore(39)).toBeCloseTo(50 + (9 * 49) / 69, 2);
    // The band runs from the anchor (30) to the ceiling (99), so its span is 69 raw points.
    expect(remapMatchScore(78)).toBeCloseTo(50 + (48 * 49) / 69, 2);
    expect(remapMatchScore(89)).toBeCloseTo(50 + (59 * 49) / 69, 2);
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
  it("keeps raw order where the band has room, and floors everything at or below the anchor", () => {
    // Owner, 15 Dec: below the anchor there is no room by design - a row that matches nothing and a row that matches
    // nothing while being two hours newer are both a 50, because neither has any fit to show. Above the anchor the
    // order has to survive: half a raw point is half a raw point.
    for (const raw of [0.5, 3, 12, 20, 25, 30]) expect(remapMatchScore(raw)).toBe(50);
    expect(remapMatchScore(60.5)).toBeGreaterThan(remapMatchScore(60));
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
  it("a server score is only clamped, and the browser fit fallback goes through the one display transform", () => {
    // Owner, 21 Dec (option (a)): the resume curve is out of every printed number, so the fallback is no longer remapped
    // - it takes the same displaySumScore the feed takes, which keeps this a wiring cell rather than a claim about a
    // band that no longer exists.
    expect(displayMatchScore({ matchScore: remapMatchScore(30) }, null)).toBe(50);
    // Row 287: this used to read `expect(displayMatchScore({}, { score: 78 })).toBe(displaySumScore(78))`, which is a
    // tautology - the fallback branch IS displaySumScore(fallback.score) - so it would have passed with the wiring
    // replaced by the raw number. These assert values the raw number cannot produce: the display floor turns a 3 into 35
    // and the ceiling turns a 100 into 99, while the server path is clamped only and prints the 3 as a 3. A cell that
    // compares the function to itself is not a cell.
    expect(displayMatchScore({}, { score: 3 })).toBe(35);
    expect(displayMatchScore({}, { score: 100 })).toBe(99);
    expect(displayMatchScore({ matchScore: 3 }, null)).toBe(3);
    expect(displayMatchScore({}, { score: 78 })).toBe(78);
    // A zero fallback lands on the display minimum like every other path.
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
    // Main, 19 Dec: the resume path prints on its own map, whose floor is the zero rule (35), not the preference
    // band's 50. The assertion that matters here is the order: a staff title prints below an on-level one.
    expect(staff).toBeGreaterThanOrEqual(ZERO_MATCH_DISPLAY);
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
      expect(displayScoreFromRankedRow(r)!).toBeGreaterThanOrEqual(ZERO_MATCH_DISPLAY);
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
  it("the dashboard prints the card's number, surface to surface", () => {
    for (const row of rows) {
      const raw = scoreJobRecommendation(row as never, answers, now).score;
      // The claim is parity, not arithmetic: the dashboard's number and the card's number for the same row and answers
      // are the same value. It survives the curve being removed, because what it compares is two surfaces.
      const diag = withSharedScore(computeFitDiagnostics(candidate, { id: row.id, title: row.title, location: "Remote", remote: true, category: "engineering", skills: [], description: "" } as never), displaySumScore(raw));
      expect(diag.score).toBe(clampMatchScore(sharedDisplayScore(row, answers, true, now)!));
    }
  });
  // The floor mark, on a row that actually floors (26 Dec 2026). The corpus above is made of rows that match, so none
  // of them floors - which means an equivalence cell over that corpus can stay green with the mark removed. This row is
  // built to land under the floor, and the precondition is ASSERTED rather than assumed: if a scorer change lifts it
  // above ZERO_MATCH_DISPLAY, this cell says so instead of passing quietly through a branch it never entered.
  it("a row under the display floor is served with the floor MARKED, and its parts carry the measurement", () => {
    const flooredRow = {
      id: "f0", title: "Warehouse Operative", location: "Columbus, Ohio", remote: false, job_type: "full-time",
      category: "logistics", skills: [], description: "", salary_text: "",
      posted_at: new Date(now - 200 * 86400000).toISOString(),
    };
    const raw = scoreJobRecommendation(flooredRow as never, answers, now).score;
    expect(displaySumScore(raw), "the fixture must land under the floor for this cell to mean anything").toBe(ZERO_MATCH_DISPLAY);
    const n = sharedDisplayScore(flooredRow as never, answers, true, now)!;
    expect(n).toBe(ZERO_MATCH_DISPLAY);
    const b = sharedDisplayBreakdown(flooredRow as never, answers, true, now)!;
    expect(b.floorApplied, "a floored number is marked as a minimum").toBe(true);
    const shares = b.shares!;
    const sum = shares.skills + shares.experience + shares.seniority + shares.industry;
    expect(sum, "the parts carry the measurement, below the printed floor").toBeLessThan(n);
  });

  it("top10 keeps the raw <= 0 gate", () => {
    // This used to be two assertions, the second of which read the route's source for the exact expression
    // `withSharedScore(computeFitDiagnostics(candidate, standardizedJob), displaySumScore(shared.score))`. The route
    // contained that text and still served ten rows on the floor at 35, because the number and the parts came from
    // two different scorers - a source grep cannot see that, which is what both reviewers said it could not.
    // The number and its parts are now pinned by a cell that drives the route and reads the row
    // (paidGatingMatrix, S6 "one number, its own parts, and a revision on every row"). Only the gate stays here,
    // because a gate is a statement about which rows are dropped, and that is a thing a source line can state.
    // 26 Dec 2026, option (a): the gate now applies only to a row that was scored. An unscored row - a reader with no
    // resume - is not a zero-match row, so it is served with a null number rather than dropped by this line.
    //
    // Both deployments, and the SAME line in both. The first version of this guard matched one exact string, which
    // meant it had to be edited every time the line it guards changed - and a pin that is edited on every change is a
    // pin that gets edited carelessly. What the guard is actually for is that the two surfaces agree about which rows
    // they drop, so it reads the line out of each file and compares them to each other.
    const gateLine = (file: string) => {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      const found = source.match(/^\s*if \([^\n]*shared\.score <= 0\) return \[\];$/m);
      expect(found, `${file} still drops a scored row at or below zero`).not.toBeNull();
      return found![0].trim();
    };
    const appGate = gateLine("src/app/api/jobs/top10/route.ts");
    const twinGate = gateLine("netlify/functions/jobs-top10.ts");
    expect(twinGate, "the twin drops the same rows the app route drops").toBe(appGate);
  });
});
