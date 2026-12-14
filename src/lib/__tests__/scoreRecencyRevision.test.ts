import { readFileSync } from "fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { scoreInputRevision } from "@/lib/matcher/scoring";
import { matchScoreSnapshot, recallMatchScore, reconcileFeedWithDetail, rememberMatchScores } from "@/lib/matcher/scoreCache";
import { rankJobsByRecommendation, scoreJobRecommendation, withFeedScore, type OnboardingAnswers } from "@/lib/jobs/recommendations";
import { sharedRawScore } from "@/lib/jobs/displayScore";
// This file pins how the score-input REVISION follows the scorer's recency step. The revision hashes the raw scorer's
// integer recency, so the invariant is tied to the raw score on its old integer display scale (round, clamp 10..99),
// not to the 9 Dec remapped number (covered in matchScoreRemap.test.ts). Disclosed test edit.
const sharedDisplayScore = (row: any, answers: any, paid: boolean, now: number) => {
  const raw = sharedRawScore(row, answers, paid, now);
  return raw === null ? null : Math.max(10, Math.min(99, Math.round(raw)));
};
import type { CandidateProfile } from "@/lib/resume/types";

// gap #60/#43 time validity: the shared score's recency points (continuous decay from 5, halving every 7 days;
// rounded at the display clamp) change as a job ages, so the score-input revision must change with them,
// evaluated at the same instant the score was computed at. The revision hashes the integer recency
// contribution, so it is stable between refetches and moves when the displayed score does.
const H = 3600e3;
const POSTED = Date.parse("2026-11-20T00:00:00Z");
const at = (hours: number, ms = 0) => POSTED + hours * H + ms;

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
});
// A wall clock far from every instant under test: any scorer/revision path that ignores the passed instant and
// reads the clock instead shows up as a mismatch.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2030-01-01T00:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const row = {
  id: "j1",
  title: "Frontend Engineer",
  location: "Remote",
  remote: true,
  remote_scope: "worldwide",
  remote_eligibility: null,
  job_type: "full-time",
  category: "software",
  country_code: "US",
  posted_at: "2026-11-20T00:00:00Z",
  created_at: "2026-11-01T00:00:00Z",
  first_seen_at: "2026-11-01T00:00:00Z",
  description: "React",
  skills: ["React"],
  salary_text: null,
  salary_min: 100000,
  salary_max: 150000,
  currency: "USD",
  salary_period: "yearly",
};
const answers: OnboardingAnswers = { roles: ["Frontend Engineer"] };

// Continuous recency: 5 * 0.5^(ageHours/168), rounded at the display clamp. The rest of this row's score is an
// integer (70), so the displayed score moves exactly when the integer recency contribution does.
const TABLE: [string, number, number][] = [
  ["posted", at(0), 75],
  ["24h", at(24), 75],   // recency 4.53 -> 74.53 -> 75
  ["48h", at(48), 74],   // recency 4.10 -> 74
  ["72h", at(72), 74],   // recency 3.72 -> 74
  ["96h", at(96), 73],   // recency 3.36 -> 73
  ["7d exactly", at(168), 73], // recency 2.5 -> 72.5 -> 73
  ["8d", at(192), 72],   // recency 2.26 -> 72
  ["14d", at(336), 71],  // recency 1.25 -> 71
  ["30d", at(720), 70],  // recency 0.26 -> 70
  ["90d", at(2160), 70],
];

describe("score-input revision follows the scorer's recency state", () => {
  it.each([true, false])("Pro=%s: a score change changes the revision; an equal displayed score keeps it", (paid) => {
    const scores = TABLE.map(([, now]) => sharedDisplayScore(row, answers, paid, now));
    expect(scores).toEqual(TABLE.map(([, , s]) => s));
    const revs = TABLE.map(([, now]) => scoreInputRevision(row, paid, now));
    for (let i = 0; i < TABLE.length; i++) {
      for (let j = i + 1; j < TABLE.length; j++) {
        const label = `${TABLE[i][0]} vs ${TABLE[j][0]}`;
        if (scores[i] === scores[j]) expect(revs[i], label).toBe(revs[j]);
        else expect(revs[i], label).not.toBe(revs[j]);
      }
    }
  });

  it("identical input and instant give an identical revision; the instant is explicit, not the wall clock", () => {
    expect(scoreInputRevision({ ...row }, true, at(5))).toBe(scoreInputRevision(row, true, at(5)));
    expect(scoreJobRecommendation(row, answers, at(1)).breakdown.recencyScore).toBeCloseTo(4.98, 2);
    expect(scoreJobRecommendation(row, answers, at(200)).breakdown.recencyScore).toBeCloseTo(2.19, 2);
    // Ranked scores keep the fractional recency (rounded only at the display clamp)
    expect(rankJobsByRecommendation([row], answers, at(1))[0].matchScore).toBeCloseTo(74.98, 2);
    expect(rankJobsByRecommendation([row], answers, at(800))[0].matchScore).toBeCloseTo(70.18, 2);
  });

  it("missing or invalid dates score no recency and never invalidate over time", () => {
    for (const dates of [
      { posted_at: null, created_at: null, first_seen_at: null },
      { posted_at: "not-a-date", created_at: null, first_seen_at: null },
    ]) {
      const r = { ...row, ...dates };
      const scores = TABLE.map(([, now]) => sharedDisplayScore(r, answers, true, now));
      expect(new Set(scores)).toEqual(new Set([70]));
      expect(new Set(TABLE.map(([, now]) => scoreInputRevision(r, true, now))).size).toBe(1);
    }
  });

  it("uses the scorer's own posted_at -> created_at -> first_seen_at fallback", () => {
    const byCreated = { ...row, posted_at: null, created_at: "2026-11-20T00:00:00Z" };
    const byFirstSeen = { ...row, posted_at: null, created_at: null, first_seen_at: "2026-11-20T00:00:00Z" };
    for (const r of [byCreated, byFirstSeen]) {
      expect(sharedDisplayScore(r, answers, true, at(24))).toBe(75);
      expect(sharedDisplayScore(r, answers, true, at(48))).toBe(74);
      expect(scoreInputRevision(r, true, at(24))).not.toBe(scoreInputRevision(r, true, at(48)));
    }
    // posted_at wins over a newer created_at: still the posted_at tier
    const postedWins = { ...row, posted_at: "2026-10-01T00:00:00Z", created_at: "2026-11-20T00:00:00Z" };
    expect(sharedDisplayScore(postedWins, answers, true, at(1))).toBe(70);
    // A future date counts as fresh (age clamped at 0), as the scorer does today
    expect(sharedDisplayScore(row, answers, true, at(-48))).toBe(75);
  });

  it("keeps Free paid-field isolation and the salary_period invalidation", () => {
    const now = at(3);
    expect(scoreInputRevision({ ...row, description: "x", skills: [], salary_min: 1, salary_period: "hourly" }, false, now)).toBe(
      scoreInputRevision(row, false, now)
    );
    expect(scoreInputRevision({ ...row, salary_period: "monthly" }, true, now)).not.toBe(scoreInputRevision(row, true, now));
  });
});

describe("cached and feed scores across a recency step", () => {
  const cand = {
    name: "A", email: "", phone: "", headline: "Engineer", summary: "", skills: ["React"], experience: [], education: [],
    certifications: [], confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
  } as CandidateProfile;
  // What a response at `now` carries for the job: score and revision from the same instant
  const live = (now: number, withScore = false) => ({
    id: "j1",
    scoreRevision: scoreInputRevision(row, true, now) as string | null,
    matchScore: withScore ? sharedDisplayScore(row, answers, true, now) : undefined,
  });

  // Integer recency flips 3 -> 2 at exactly 168h (r = 2.5) and 1 -> 0 at ~558h (r = 0.5).
  it("localStorage: reused within the same integer recency step, rejected after it", () => {
    const snap = matchScoreSnapshot(cand, "p1");
    const stored = live(at(168, -60_000), true);
    rememberMatchScores(snap, [stored]);
    expect(recallMatchScore(snap, live(at(168)))).toBe(stored.matchScore);
    expect(recallMatchScore(snap, live(at(168, 1)))).toBeNull();
  });

  it("localStorage: same step around the 1 -> 0 step near 558h, rejected after it", () => {
    const snap = matchScoreSnapshot(cand, "p1");
    const stored = live(at(558, -60_000), true);
    rememberMatchScores(snap, [stored]);
    expect(recallMatchScore(snap, live(at(558)))).toBe(stored.matchScore);
    expect(recallMatchScore(snap, live(at(559)))).toBeNull();
  });

  it("feed score: adopted in the same recency step, dropped after one; unknown revision never adopted", () => {
    const feed = [live(at(23), true)];
    expect(withFeedScore(live(at(24)), feed).matchScore).toBe(75);
    expect(withFeedScore(live(at(48)), feed).matchScore).toBeUndefined();
    expect(reconcileFeedWithDetail(feed, live(at(96), true))[0].matchScore).toBe(73);
    expect(reconcileFeedWithDetail(feed, live(at(96)))[0].matchScore).toBeNull();
    expect(reconcileFeedWithDetail(feed, live(at(20), true))).toBe(feed);
    expect(withFeedScore({ id: "j1", scoreRevision: null, matchScore: undefined }, feed).matchScore).toBeUndefined();
  });

  it("list and detail agree for the same row and instant", () => {
    const detailRow = Object.fromEntries(Object.entries(row).reverse());
    for (const [, now] of TABLE) {
      expect(scoreInputRevision(detailRow, true, now)).toBe(scoreInputRevision(row, true, now));
      expect(scoreInputRevision(detailRow, false, now)).toBe(scoreInputRevision(row, false, now));
    }
  });
});

describe("routes stamp score and revision from one reference instant", () => {
  const files = [
    "src/app/api/jobs/recommended/route.ts",
    "src/app/api/jobs/search/route.ts",
    "src/app/api/jobs/pro/route.ts",
    "src/lib/jobs/service.ts",
  ];
  /** Every call to a scoring entry point, with its full argument list, paren-balanced. */
  const callBlocks = (source: string): string[] => {
    const out: string[] = [];
    const re = /\b(scoreInputRevision|sharedDisplayScore|rankJobsByRecommendation)\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source))) {
      let depth = 0;
      let i = m.index + m[0].length - 1;
      for (; i < source.length; i++) {
        if (source[i] === "(") depth++;
        else if (source[i] === ")") {
          depth--;
          if (depth === 0) break;
        }
      }
      out.push(source.slice(m.index, i + 1));
    }
    return out;
  };

  it.each(files)("%s", (file) => {
    const source = readFileSync(file, "utf8");
    // Comments mention these calls by name ("sharedDisplayScore(..., includePaidInputs=false)"); a comment is not a
    // call, so strip them before extracting.
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    const calls = callBlocks(code);
    expect(calls.some((c) => c.includes("scoreInputRevision("))).toBe(true);
    // Each call passes the response's one instant. Checked over the WHOLE call, not one line: a multi-line call
    // must still carry `scoredAt` and must not compute its own instant. That is what makes this a real assertion -
    // it fails for `scoredAt` computed twice, for a second `Date.now()` passed in, and for a call that drops it.
    for (const c of calls) {
      expect(c.includes("scoredAt"), c.slice(0, 120)).toBe(true);
      expect(/Date\.now\(\)/.test(c), c.slice(0, 120)).toBe(false);
    }
    expect(source).toMatch(/const scoredAt = Date\.now\(\);/);
  });
});
