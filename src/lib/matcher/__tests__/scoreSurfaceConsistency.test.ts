/**
 * Rows 12 and 43: one job + one profile => one number and one label on every surface; a changed score is detectable.
 * Scoring maths and labels are NOT changed here. Disagreements found are pinned below and listed as owner questions.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clampMatchScore, displayMatchScore, scoreInputRevision } from "@/lib/matcher/scoring";
import { reconcileFeedWithDetail, scoreRevisionCheck } from "@/lib/matcher/scoreCache";
import { getFlagDefinition } from "@/lib/flags/flags";
import { getMatchThresholdLabel } from "@/components/dashboard/WhyMatchPanel";

const src = (p: string) => readFileSync(p, "utf8");
// The label rule as written in JobDetailView and JobAiToolsPanel (asserted below to be the literal source in both).
const DETAIL_LABEL_RULE = `matchScore > 70
        ? "Great match"
        : matchScore >= 50
        ? "Good match"
        : "Fair match"`;
const detailLabel = (n: number | null) => (n === null ? null : n > 70 ? "Great match" : n >= 50 ? "Good match" : "Fair match");

// Same job/profile through each client path. Card (page.tsx getJobMatchScore, Pro): server score, else fit fallback.
// Detail (JobDetailView) and AI panel (JobAiToolsPanel): displayMatchScore(job, diagnostics).
const card = (job: { matchScore?: number | null }, fit: { score: number } | null) =>
  typeof job.matchScore === "number" && !isNaN(job.matchScore) ? displayMatchScore(job, null) : displayMatchScore(job, fit);
const detail = (job: { matchScore?: number | null }, fit: { score: number } | null) => displayMatchScore(job, fit);

describe("rows 12/43: card, detail and AI panel show one number and one label", () => {
  const cases: Array<[string, number | null | undefined, { score: number } | null]> = [
    ["server score integer", 64, { score: 30 }],
    ["rounds up at .5 across the label boundary", 70.5, null],
    ["rounds down just below the boundary", 70.49, null],
    ["50 boundary from 49.5", 49.5, null],
    ["below the floor clamps to 10", 3, null],
    ["above the ceiling clamps to 99", 140, null],
    ["NaN server score falls back to fit", Number.NaN, { score: 77.2 }],
    ["missing server score falls back to fit", undefined, { score: 41 }],
    ["null server score, no fit: no number", null, null],
    ["missing everything: no number", undefined, null],
  ];
  for (const [name, matchScore, fit] of cases) {
    it(name, () => {
      const job = { matchScore };
      const c = card(job, fit), d = detail(job, fit);
      expect(c).toBe(d);
      expect(detailLabel(c)).toBe(detailLabel(d));
      if (c !== null) expect(c).toBe(clampMatchScore(c));
    });
  }

  it("server score wins over a different fit score on both surfaces", () => {
    expect(card({ matchScore: 55 }, { score: 90 })).toBe(55);
    expect(detail({ matchScore: 55 }, { score: 90 })).toBe(55);
  });

  it("detail and AI panel use the identical label rule (literal source)", () => {
    expect(src("src/components/jobs/JobDetailView.tsx")).toContain(DETAIL_LABEL_RULE);
    expect(src("src/components/jobs/JobAiToolsPanel.tsx")).toContain(DETAIL_LABEL_RULE);
  });

  it("card and detail both go through displayMatchScore (no second formatter)", () => {
    expect(src("src/app/jobs/page.tsx")).toContain("return displayMatchScore(job, computeFitDiagnostics(candidate, toFitInput(job)));");
    expect(src("src/components/jobs/JobDetailView.tsx")).toContain("const matchScore = isUnlocked ? displayMatchScore(job, diagnostics) : freeServerScore;");
  });

  it("Free card and Free detail accept only the server's '.f.' score (same rule on both)", () => {
    const rule = `typeof job.scoreRevision === "string" && job.scoreRevision.includes(".f.")`;
    expect(src("src/app/jobs/page.tsx")).toContain(rule);
    expect(src("src/components/jobs/JobDetailView.tsx")).toContain(rule);
  });
});

describe("rows 12/43: server list and detail stamp the same number and revision", () => {
  const row = { id: "j1", title: "Backend Engineer", location: "Berlin", remote: false, category: "engineering", country_code: "DE",
    posted_at: "2026-12-01T00:00:00Z", description: "Go, Postgres", skills: ["go"], salary_min: 70000, salary_max: 90000, currency: "EUR" };
  const t = Date.parse("2026-12-04T00:00:00Z");

  it("same row, same instant => same revision; any score input change => new revision", () => {
    expect(scoreInputRevision(row, true, t)).toBe(scoreInputRevision({ ...row }, true, t));
    expect(scoreInputRevision({ ...row, title: "Senior Backend Engineer" }, true, t)).not.toBe(scoreInputRevision(row, true, t));
    expect(scoreInputRevision({ ...row, skills: ["rust"] }, true, t)).not.toBe(scoreInputRevision(row, true, t));
  });

  it("Free revision ignores paid inputs and is tagged .f.; Pro is tagged .p.", () => {
    expect(scoreInputRevision({ ...row, skills: ["rust"] }, false, t)).toBe(scoreInputRevision(row, false, t));
    expect(scoreInputRevision(row, false, t)).toContain(".f.");
    expect(scoreInputRevision(row, true, t)).toContain(".p.");
  });

  it("search list and Pro detail call the same score and revision functions at one reference instant", () => {
    const search = src("src/app/api/jobs/search/route.ts"), pro = src("src/app/api/jobs/pro/route.ts");
    expect(search).toContain("scoreRevision: scoreInputRevision(row, true, scoredAt),");
    expect(search).toContain("matchScore: sharedDisplayScore(row, displayAnswers, isPro, scoredAt),");
    expect(pro).toContain("scoreRevision: scoreInputRevision(row, true, scoredAt),");
    expect(pro).toContain("matchScore: sharedDisplayScore(row, displayAnswers, true, scoredAt),");
  });
});

describe("rows 12/43: revision check (stale is detected, never silent)", () => {
  it("same / stale / unknown", () => {
    expect(scoreRevisionCheck({ id: "a", scoreRevision: "1.p.x" }, { id: "a", scoreRevision: "1.p.x" })).toEqual({ status: "same", revision: "1.p.x" });
    expect(scoreRevisionCheck({ id: "a", scoreRevision: "1.p.x" }, { id: "a", scoreRevision: "1.p.y" })).toEqual({ status: "stale", cardRevision: "1.p.x", detailRevision: "1.p.y" });
    expect(scoreRevisionCheck({ id: "a", scoreRevision: null }, { id: "a", scoreRevision: "1.p.y" })).toMatchObject({ status: "stale", cardRevision: null });
    expect(scoreRevisionCheck({ id: "a", scoreRevision: "1.p.x" }, { id: "a", scoreRevision: null }).status).toBe("unknown");
    expect(scoreRevisionCheck({ id: "a", scoreRevision: "1.p.x" }, { id: "b", scoreRevision: "1.p.x" }).status).toBe("unknown");
    expect(scoreRevisionCheck(null, { id: "a", scoreRevision: "1.p.x" }).status).toBe("unknown");
  });

  const feed = [{ id: "a", scoreRevision: "1.p.old", matchScore: 60 }, { id: "b", scoreRevision: "1.p.b", matchScore: 50 }];
  const fresh = { id: "a", scoreRevision: "1.p.new", matchScore: 72 };

  it("flag OFF (default arg): reconcile output is byte-identical to before this change", () => {
    const off = reconcileFeedWithDetail(feed, fresh);
    expect(JSON.stringify(off)).toBe(JSON.stringify([{ id: "a", scoreRevision: "1.p.new", matchScore: 72 }, feed[1]]));
    expect(off[0]).not.toHaveProperty("scoreRevisionStaleFrom");
    expect(reconcileFeedWithDetail(feed, { ...fresh, scoreRevision: "1.p.old" })).toBe(feed);
  });

  it("flag ON: the card adopts the detail revision and records the stale one it replaced", () => {
    const on = reconcileFeedWithDetail(feed, fresh, true);
    expect(on[0]).toEqual({ id: "a", scoreRevision: "1.p.new", matchScore: 72, scoreRevisionStaleFrom: "1.p.old" });
    expect(scoreRevisionCheck(on[0], fresh).status).toBe("same");
    expect(on[1]).toBe(feed[1]);
    // Same revision: nothing to flag, same array.
    expect(reconcileFeedWithDetail(feed, { ...fresh, scoreRevision: "1.p.old" }, true)).toBe(feed);
  });

  it("flag is registered public-build, default OFF, and page.tsx reads it literally", () => {
    expect(getFlagDefinition("NEXT_PUBLIC_SCORE_REVISION_CHECK_ENABLED")).toMatchObject({ defaultEnabled: false, scope: "public-build" });
    const page = src("src/app/jobs/page.tsx");
    expect(page).toContain(`const SCORE_REVISION_CHECK_ENABLED = process.env.NEXT_PUBLIC_SCORE_REVISION_CHECK_ENABLED === "true";`);
    expect(page).toContain("reconcileFeedWithDetail(prev, selectedJob, SCORE_REVISION_CHECK_ENABLED)");
  });
});

describe("rows 12/43: PINNED disagreements (owner questions, not fixed here)", () => {
  it("Q1: the dashboard WhyMatchPanel says 'Strong match' where detail/AI panel say 'Great match' (same >70 threshold)", () => {
    expect(getMatchThresholdLabel(71)).toBe("Strong match");
    expect(detailLabel(71)).toBe("Great match");
    expect(getMatchThresholdLabel(50)).toBe("Good match");
    expect(getMatchThresholdLabel(49)).toBe("Fair match");
  });

  it("Q2: WhyMatchPanel's number is the browser fit score only; it ignores the server matchScore the card/detail show", () => {
    const panel = src("src/components/dashboard/WhyMatchPanel.tsx");
    expect(panel).toContain("const overallScore = diagnostics\n    ? Math.max(10, Math.min(99, Math.round(diagnostics.score)))");
    expect(panel).not.toContain("displayMatchScore");
  });

  it("Q3: /api/jobs/recommended falls back to raw onboarding answers when displayAnswers is null; search and Pro detail do not", () => {
    expect(src("src/app/api/jobs/recommended/route.ts")).toContain("sharedDisplayScore(row, displayAnswers || (isPersonalized || hasResumeSignals(answers.resumeProfile) ? answers : null), isPro, scoredAt)");
    expect(src("src/app/api/jobs/pro/route.ts")).not.toContain("displayAnswers ||");
  });
});
