import { describe, expect, it } from "vitest";
import { ZERO_MATCH_DISPLAY, boostBelow80, displaySumScore, remapResumeScore } from "@/lib/matcher/scoring";
import { boostBelow80, sharedDisplayScore, sharedRawScore } from "@/lib/jobs/displayScore";
import { scoreJobRecommendation } from "@/lib/jobs/recommendations";
import { orderPageRows } from "@/lib/jobs/pageOrder";

// Main, 19 Dec 2026, on the owner's ask to make the score right: the resume score is a scale with no free floor, and
// the display map it was going through was built for the preference ranking, which has one. These cells pin the two
// rules that changed and nothing else.

describe("the resume score's own display map", () => {
  it("uses the whole scale: a zero prints the zero rule, one raw point is one printed point", () => {
    expect(remapResumeScore(0)).toBe(ZERO_MATCH_DISPLAY);
    expect(remapResumeScore(1)).toBeCloseTo(35.64, 2);
    expect(remapResumeScore(50)).toBeCloseTo(35 + 32, 2);
    expect(remapResumeScore(100)).toBe(99);
  });

  it("no longer throws away the bottom of the scale", () => {
    // The old band anchored at raw 30, so every raw value from 1 to 30 printed exactly 50 and a card at 50 could be a
    // near-miss or a third of the way up. These two rows are 20 raw points apart and must print differently.
    expect(remapResumeScore(10)).not.toBe(remapResumeScore(30));
    expect(remapResumeScore(10)).toBeLessThan(remapResumeScore(30));
    // And a weak-but-positive match prints below the old floor of 50, which is the point of using the whole scale.
    expect(remapResumeScore(20)).toBeLessThan(50);
    const printed = new Set<number>();
    for (let r = 1; r <= 100; r += 1) printed.add(Math.round(remapResumeScore(r)));
    expect(printed.size).toBeGreaterThan(60);
  });

  it("stays monotone, which is what lets the card print the number the feed sorted by", () => {
    let prev = -1;
    for (let r = 0; r <= 110; r += 0.25) {
      const v = remapResumeScore(r);
      expect(v).toBeGreaterThanOrEqual(prev);
      expect(v).toBeLessThanOrEqual(99);
      prev = v;
    }
  });
});

describe("+15 below 80, decayed to zero at the boundary (owner, 13 Dec)", () => {
  it("gives fifteen points at the bottom and none at the boundary", () => {
    expect(boostBelow80(1)).toBeCloseTo(1 + 15 * (1 - 1 / 80), 6);
    expect(boostBelow80(40)).toBeCloseTo(47.5, 6);
    expect(boostBelow80(79)).toBeCloseTo(79 + 15 / 80, 6);
    expect(boostBelow80(80)).toBe(80);
    expect(boostBelow80(90)).toBe(90);
  });

  it("leaves a zero alone, so the never-zero rule still prints it as 35", () => {
    expect(boostBelow80(0)).toBe(0);
  });

  it("never lowers a score and never breaks the order across the whole range", () => {
    // The point of the decay over the step: raw 79 must print below raw 80, not above it.
    let prev = -1;
    for (let r = 0; r <= 110; r += 0.25) {
      const v = boostBelow80(r);
      expect(v).toBeGreaterThanOrEqual(r);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    expect(remapResumeScore(boostBelow80(79))).toBeLessThan(remapResumeScore(boostBelow80(80)));
  });

  // Owner, 21 Dec (option (a)): the +15 is out of the printed number entirely - the number is the sum of the parts - so
  // "applied exactly once" becomes "applied never, and the display transform is applied exactly once". The cells below
  // keep their intent: a transform the call site owns must not be applied twice on the way to the card.
  it("is applied exactly once - a decay fades a second time, so the call site owns that", () => {
    const raw = 65;
    const once = boostBelow80(raw);
    expect(boostBelow80(once)).not.toBeCloseTo(once, 6);
    const now = Date.UTC(2026, 11, 19);
    const answers = {
      roles: ["backend engineer"], experienceLevel: "mid", categories: ["engineering"], remotePreference: "remote",
      resumeProfile: { jobTitles: ["Backend Engineer"], skills: ["node.js"], preferredRoles: ["Backend Engineer"], yearsOfExperience: 5 },
    } as never;
    const row = {
      id: "r1", title: "Backend Engineer", location: "Remote", remote: true, remote_scope: "worldwide", job_type: "full-time",
      category: "engineering", description: "Node.js services. 3+ years of experience.", posted_at: new Date(now).toISOString(),
    };
    const computed = scoreJobRecommendation(row as never, answers, now).score;
    // The ordering key is the computed score itself now: the +15 is gone from the path, so there is nothing left to
    // apply twice and the sort sees exactly what the scorer produced.
    const shown = sharedRawScore(row, answers, true, now)!;
    expect(shown).toBeCloseTo(computed, 6);
    // The display transform is the one that must be applied once: displaySumScore of the same raw total.
    expect(sharedDisplayScore(row, answers, true, now)).toBe(displaySumScore(computed));
  });

  it("is what sharedRawScore returns, so the sort and the card both see it", () => {
    const now = Date.UTC(2026, 11, 19);
    const answers = {
      roles: ["backend engineer"], experienceLevel: "mid", categories: ["engineering"], remotePreference: "remote",
      resumeProfile: { jobTitles: ["Backend Engineer"], skills: ["node.js"], preferredRoles: ["Backend Engineer"], yearsOfExperience: 5 },
    } as never;
    const row = {
      id: "r1", title: "Backend Engineer", location: "Remote", remote: true, remote_scope: "worldwide", job_type: "full-time",
      category: "engineering", description: "Node.js services. 3+ years of experience.", posted_at: new Date(now).toISOString(),
    };
    const raw = scoreJobRecommendation(row as never, answers, now).score;
    expect(raw).toBeGreaterThan(0);
    expect(raw).toBeLessThan(80);
    // Owner, 21 Dec: the sort key and the card are the same number now. The sort sees the raw total, and the card prints
    // displaySumScore of that same total, so no curve sits between what the feed ordered by and what the reader reads.
    expect(sharedRawScore(row, answers, true, now)).toBeCloseTo(raw, 6);
    expect(sharedDisplayScore(row, answers, true, now)).toBe(displaySumScore(raw));
  });

  it("keeps the page's order equal to the number on the card", () => {
    const raws = [12, 30, 64.35, 79, 80, 96];
    const rows = raws.map((raw, i) => ({ id: `p${i}`, posted_at: new Date(Date.UTC(2026, 11, 19 - i)).toISOString() }));
    const ordered = orderPageRows(rows, {
      rawScoreOf: (row) => raws[Number(String(row.id).slice(1))],
      tierOf: () => 0,
      pageTo: rows.length - 1,
      pageSize: rows.length,
    });
    const printed = ordered.map((e) => e.displayed!);
    expect(printed).toEqual([...printed].sort((a, b) => b - a));
  });
});
