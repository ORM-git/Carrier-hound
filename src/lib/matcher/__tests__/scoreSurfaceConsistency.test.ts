/**
 * Rows 12 and 43: one job + one profile => one number and one label on every surface; a changed score is detectable.
 * Scoring maths and labels are NOT changed here. Disagreements found are pinned below and listed as owner questions.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clampMatchScore, displayMatchScore, displaySumScore, scoreInputRevision } from "@/lib/matcher/scoring";
import { sharedDisplayScore, sharedRawScore } from "@/lib/jobs/displayScore";
import { reconcileFeedWithDetail, scoreRevisionCheck } from "@/lib/matcher/scoreCache";
import { getFlagDefinition } from "@/lib/flags/flags";
import { getMatchThresholdLabel, panelOverallScore } from "@/components/dashboard/WhyMatchPanel";
import { MATCH_TIER_CARD_LABEL, MATCH_TIER_SENTENCE_LABEL, matchTier } from "@/lib/jobs/matchLabel";

const src = (p: string) => readFileSync(p, "utf8");
// Owner report 9 Dec: the ladder is no longer duplicated per surface. Every label comes from
// src/lib/jobs/matchLabel.ts, so these helpers read that table rather than a copy of it.
const detailLabel = (n: number | null) => {
  const tier = matchTier(n);
  return tier ? MATCH_TIER_SENTENCE_LABEL[tier] : null;
};
const cardLabel = (n: number | null) => {
  const tier = matchTier(n);
  return tier ? MATCH_TIER_CARD_LABEL[tier] : null;
};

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
    for (const file of ["src/components/jobs/JobDetailView.tsx", "src/components/jobs/JobAiToolsPanel.tsx", "src/components/jobs/JobCardContent.tsx", "src/components/dashboard/WhyMatchPanel.tsx"]) {
      const text = src(file);
      expect(text).not.toContain('"Great match"\n        : matchScore >= 50');
      expect(text).not.toMatch(/matchScore > 70[\s\S]{0,80}Great match/);
      expect(text).not.toMatch(/matchScore >= 80[\s\S]{0,60}STRONG MATCH/);
    }
  });

  it("card and detail both go through displayMatchScore (no second formatter)", () => {
    // The card's gates moved into one shared function (src/lib/matcher/displayScore.ts), used by the card and the
    // tracker badge alike; the fallback still resolves through displayMatchScore rather than a second formatter.
    expect(src("src/lib/matcher/displayScore.ts")).toContain("return displayMatchScore(job, computeFitDiagnostics(candidate, toFitInput(job)));");
    // Owner decision 12 Dec: the card prints only a server score, so it calls the shared gate with the local fit
    // fallback off. The detail keeps the fallback (one job, no ordering for the number to disagree with).
    expect(src("src/app/jobs/page.tsx")).toContain("return cardMatchScore(job, candidate, isPro, signedIn);");
    expect(src("src/app/jobs/page.tsx")).not.toContain("allowLocalFit: true");
    expect(src("src/components/jobs/JobDetailView.tsx")).toContain("const matchScore = isUnlocked ? displayMatchScore(job, diagnostics) : freeServerScore;");
  });

  it("Free card and Free detail accept only the server's '.f.' score (same rule on both)", () => {
    const rule = `typeof job.scoreRevision === "string" && job.scoreRevision.includes(".f.")`;
    // One copy of the rule, in the shared gate function; the card and the tracker badge both call it.
    expect(src("src/lib/matcher/displayScore.ts")).toContain(rule);
    expect(src("src/components/matcher/TrackerMatchBadge.tsx")).toContain("jobMatchScore(row, null, isPro, signedIn, { allowLocalFit: false })");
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

  it("the Free revision covers paid inputs and is tagged .f.; Pro is tagged .p.", () => {
    // Owner, 15 Dec: same inputs, same digest on both lanes. The tag stays because it says who wrote the row, not what
    // went into the hash.
    expect(scoreInputRevision({ ...row, skills: ["rust"] }, false, t)).not.toBe(scoreInputRevision(row, false, t));
    expect(scoreInputRevision(row, false, t)).toContain(".f.");
    expect(scoreInputRevision(row, true, t)).toContain(".p.");
  });

  it("search list and Pro detail print one number from one instant, proven by calling their functions", () => {
    // Main, 28 Dec: this cell used to pin the exact text of the route's score stamps, and a dedupe in the search payload
    // map - one score per row instead of two - broke it while the property it names was untouched. A substring cannot
    // prove "one number at one instant": two surfaces can both contain a string and still compute at different instants,
    // and a renamed variable proves nothing at all. So the property is proven by CALLING the functions the two surfaces
    // call, and the source half is narrowed to the two things text can actually show - one reference instant per
    // request, and one computed value feeding both the number and its revision.
    const answers = {
      roles: ["Backend Engineer"],
      resumeProfile: { jobTitles: ["Backend Engineer"], skills: ["Go", "Postgres"], yearsOfExperience: 4 },
    } as any;
    // The list prints sharedDisplayScore; the Pro detail composes sharedRawScore with displaySumScore. At one instant
    // those are the same number, and this equality is what a reader sees when a card and a detail disagree. Two rows,
    // because one is not enough: a row that scores above the floor maps to itself, so the equality would hold for an
    // implementation that never applied the display transform at all.
    const fixtures: Array<[string, any]> = [
      ["a row that scores above the floor", row],
      ["a row that shares nothing with the resume, where the transform moves the number", { ...row, title: "Warehouse Operative", category: "logistics", skills: [], description: "" }],
    ];
    for (const [name, candidate] of fixtures) {
      const listNumber = sharedDisplayScore(candidate, answers, true, t);
      const raw = sharedRawScore(candidate, answers, true, t);
      // A fixture that produces no number would pass this cell while proving nothing, so the number is asserted first.
      expect(listNumber, name).not.toBeNull();
      expect(listNumber, name).toBe(raw == null ? null : displaySumScore(raw));
    }
    // The teeth: the second fixture's raw score is not its own display value, so the equality above can fail. Without
    // this line the loop is satisfied by any implementation that returns the raw number unchanged.
    const zeroRaw = sharedRawScore(fixtures[1][1], answers, true, t) as number;
    expect(zeroRaw).not.toBe(displaySumScore(zeroRaw));
    // The revision both surfaces stamp is a function of the row and that same instant, so two surfaces at one instant
    // cannot describe two different computations.
    expect(scoreInputRevision(row, true, t)).toBe(scoreInputRevision({ ...row }, true, t));

    const flat = (t: string) => t.replace(/\s+/g, " ");
    const search = flat(src("src/app/api/jobs/search/route.ts"));
    // One reference instant per request. A second `Date.now()` beside a stamp is the defect this file exists to catch,
    // and it is invisible to a substring check.
    expect(search.match(/scoredAt = Date\.now\(\)/g) ?? []).toHaveLength(1);
    // The widened row's number and its revision come from ONE computation (28 Dec): the same value stamps both fields,
    // so the pair cannot sit either side of an instant. This is the shape the old pins could not tell apart from two
    // calls that happened to be present.
    expect(search).toContain("const rowScore = isPro || userId ? sharedDisplayScore(row, displayAnswers, isPro, scoredAt) : null;");
    expect(search).toContain("matchScore: rowScore,");
    expect(search).toContain("scoreRevision: rowScore === null ? null : scoreInputRevision(row, true, scoredAt, displayAnswers),");
    // The single/detail branch keeps its own pair, on the same instant variable and the same lane.
    expect(search).toContain("scoreRevision: (isPro || userId) && sharedDisplayScore(jobRow, displayAnswers, isPro, scoredAt) !== null ? scoreInputRevision(jobRow, isPro, scoredAt, displayAnswers) : null,");
    const pro = src("src/app/api/jobs/pro/route.ts");
    // Score issue, 25 Dec 2026: the detail scores the resolved body (`scoredRow`), as both list branches do.
    expect(flat(pro)).toContain("scoreRevision: scoreFields.matchScore === null ? null : scoreInputRevision(scoredRow, true, scoredAt, displayAnswers),");
    expect(flat(pro)).toContain("...scoreFields,");
    // #2175 moved the Pro detail off sharedDisplayScore and onto the same raw scorer plus the same remap. The
    // property this guards is unchanged - one number from the same inputs at one instant - so the assertion follows
    // the call site rather than being dropped: the detail still scores through sharedRawScore and still remaps with
    // the list's own function. Owner, 14 Dec: the detail no longer nulls a computed 0 either ("no card may render
    // without a number"), so the remap is unconditional and only a raw null stays null; the basis is stamped from the
    // same value. Brittleness worth naming: this is a source-text check, so the next call-site move breaks it again;
    // the behavioural proof of the same property is jobDetailMatchScore and the pro route's own prefs-once suite.
    expect(pro).toContain("sharedRawScore(row, answers, true, scoredAt)");
    // Main, 19 Dec: the Pro detail prints the resume score on its own display map (remapResumeScore), not on the
    // preference band remapMatchScore was built for. Same property: the detail still remaps the list's own raw value.
    // Owner, 21 Dec (option (a)): the detail still remaps the list's own raw value, with the one display transform the
    // list uses - the claim is unchanged, the function under it moved with the curve.
    expect(pro).toContain("const matchScore = raw == null ? null : displaySumScore(raw);");
    // 26 Dec (#3659): the derivation moved into proScoreFields, which stamps the basis from the same value and names
    // "read-failed" only when the score is null AND the resume read failed. The claim is unchanged, so the pin follows
    // the call site: a computed score can never be labelled a failed read.
    expect(pro).toContain(
      'const scoreBasis = matchScore == null && resumeReadFailed ? ("read-failed" as const) : scoreBasisOf(matchScore);'
    );
    expect(pro).toContain("return { matchScore, scoreBasis };");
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
  });
});

describe("rows 12/43: owner decisions 4 Dec (labels kept, panel uses the server score behind a flag, recommended fallback kept)", () => {
  it("every label surface imports the shared table instead of carrying its own", () => {
    for (const file of [
      "src/components/jobs/JobCardContent.tsx",
      "src/components/jobs/JobDetailView.tsx",
      "src/components/jobs/JobAiToolsPanel.tsx",
      "src/components/dashboard/WhyMatchPanel.tsx",
    ]) {
      expect(src(file)).toContain('from "@/lib/jobs/matchLabel"');
    }
  });

  it("labels: one descending ladder from the shared table, pinned at both boundaries", () => {
    // 80 and above is strong on every surface (owner report 9 Dec: 95 used to read "Great match" in
    // the detail and "STRONG MATCH" on the card; the cutoffs are 80/60, the pair cut on the 50-99 display band).
    for (const n of [80, 95, 99]) {
      expect(matchTier(n)).toBe("strong");
      expect(getMatchThresholdLabel(n)).toBe("Strong match");
      expect(detailLabel(n)).toBe("Strong match");
      expect(cardLabel(n)).toBe("STRONG MATCH");
    }
    for (const n of [60, 70, 79]) {
      expect(matchTier(n)).toBe("good");
      expect(getMatchThresholdLabel(n)).toBe("Good match");
      expect(cardLabel(n)).toBe("GOOD MATCH");
    }
    for (const n of [49, 50, 59]) {
      expect(matchTier(n)).toBe("fair");
      expect(getMatchThresholdLabel(n)).toBe("Fair match");
      expect(cardLabel(n)).toBe("FAIR MATCH");
    }
    // Owner, 13 Dec: a 0 carries no verdict on any surface. The tier table still maps it to "fair", but nothing renders
    // a label for it - the why-match helper returns null and the card never reaches its verdict branch for a 0.
    expect(matchTier(0)).toBe("fair");
    expect(getMatchThresholdLabel(0)).toBeNull();
    expect(detailLabel(null)).toBeNull();
  });

  // Panel OFF reference. Owner 13 Dec: the fit score is the resume scale, so every surface puts it through the resume
  // map and the +15-below-80 decay, then clamps. This is the one number the card, the detail and the panel print.
  // The panel's OFF-path number: the fit fallback through the one display transform. Owner, 21 Dec: the transform is
  // displaySumScore now, and this helper stays because the claim below is about the FLAG (OFF ignores the server score),
  // not about the transform.
  const legacyPanel = (d: { score: number } | null) => (d ? clampMatchScore(displaySumScore(d.score)) : null);
  const grid: Array<[number | null | undefined, { score: number } | null]> = [
    [88, { score: 41 }], [64, { score: 30 }], [70.5, null], [3, { score: 120 }], [Number.NaN, { score: 77.2 }],
    [undefined, { score: 41 }], [null, null], [undefined, null], [140, { score: 69.5 }], [49.5, { score: 9 }],
  ];

  // Keeper, 20 Dec: the previous version of this file only grepped the pro route's source for a function name, which
  // cannot catch a surface that prints a different number. This takes one fit score and asks three surfaces for it -
  // the card's fallback, the panel's OFF path, and the expression top10 uses on its own row - and requires one number.
  it("one row, one number: card, panel and top10's expression agree across the whole fit range", () => {
    for (const fit of [0, 1, 9, 20, 30, 41, 49.5, 64.35, 79, 79.9, 80, 90, 100]) {
      // The card and the detail both read this fallback, so it stands for both.
      const card = displayMatchScore({}, { score: fit });
      const panel = panelOverallScore({}, { score: fit }, false);
      // top10/route.ts computes its shown score with exactly this expression; both surfaces clamp it for display.
      const top10 = clampMatchScore(displaySumScore(fit));
      expect(card, `card vs top10 at fit ${fit}`).toBe(top10);
      expect(panel, `panel vs top10 at fit ${fit}`).toBe(top10);
    }
  });

  it("panel flag OFF: byte-identical to today's number (server score ignored) for every case", () => {
    for (const [matchScore, fit] of grid) expect(panelOverallScore({ matchScore }, fit, false)).toBe(legacyPanel(fit));
    for (const [matchScore, fit] of grid) expect(panelOverallScore({ matchScore }, fit)).toBe(legacyPanel(fit)); // module default = OFF
  });

  it("panel flag ON: card, detail and panel show the same number and the panel label follows it", () => {
    for (const [matchScore, fit] of grid) {
      const job = { matchScore };
      const n = panelOverallScore(job, fit, true);
      expect(n).toBe(card(job, fit));
      expect(n).toBe(detail(job, fit));
      if (n !== null) expect(getMatchThresholdLabel(n)).toBe(detailLabel(n));
    }
    expect(panelOverallScore({ matchScore: 88 }, { score: 41 }, true)).toBe(88);
  });

  it("panel reads the build-time flag literally, is registered OFF, and renders through panelOverallScore", () => {
    const panel = src("src/components/dashboard/WhyMatchPanel.tsx");
    expect(panel).toContain('const PANEL_SERVER_SCORE_ENABLED = process.env.NEXT_PUBLIC_PANEL_SERVER_SCORE_ENABLED === "true";');
    expect(panel).toContain("const overallScore = panelOverallScore(job, diagnostics);");
    expect(getFlagDefinition("NEXT_PUBLIC_PANEL_SERVER_SCORE_ENABLED")).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "public-build" });
  });

  it("KEPT (owner): /api/jobs/recommended falls back to raw onboarding answers when displayAnswers is null; search and Pro detail do not", () => {
    // The fallback now lives in one helper (displayAnswersFor) so the printed score and the stamped revision always use
    // the same answers object, which is the whole point of the stricter revision.
    expect(src("src/app/api/jobs/recommended/route.ts")).toContain("const baseDisplayAnswers = displayAnswers || (isPersonalized || hasResumeSignals(answers.resumeProfile) ? answers : null);");
    // 20 Dec: the route computes a row's score ONCE and stamps both matchScore and scoreBasis from it, in both row
    // shapes, so the number and the basis cannot disagree. The property this guards is unchanged - the recommended
    // route still scores through sharedDisplayScore over displayAnswersFor(row) - so the assertion follows the call
    // site rather than being dropped.
    // Re-pointed 2 Jan 2027 (row 362): the route now computes the score once into one object and spreads it into both
    // row shapes, so the five probes below follow the new identifiers. They still check the shape of the source rather
    // than the values the route serves - that limitation is the same as before, not new.
    const recommended = src("src/app/api/jobs/recommended/route.ts");
    expect(recommended).toContain("const matchScore = (isPro || isSignedIn) ? sharedDisplayScore(row, rowAnswers, isPro, scoredAt) : null;");
    expect(recommended).toContain("scoreBasis: scoreBasisOf(matchScore),");
    expect(recommended).toContain("scoreRevision: matchScore === null ? null : scoreInputRevision(row, proRow, scoredAt, rowAnswers),");
    // Both row shapes carry the same stamped fields, which is the property the old two-branch probes guarded.
    expect(recommended.split("...scoreFields,").length - 1).toBe(2);
    expect(src("src/app/api/jobs/pro/route.ts")).not.toContain("displayAnswers ||");
  });
});

// Score issue, 25 Dec 2026. Every surface that prints a number has to score the posting body, not the row as it was
// read: `jobs.description` is empty on most rows and the body lives in `job_descriptions`, and on the Free path
// `jobs_public` hard-codes `NULL::text AS description`, so a surface that scores the row as read scores no text at all
// by construction. The feed, the Free detail, the Pro detail and the deadline fallback are driven through their
// handlers in cardDetailOneNumber.test.ts; top10 needs a Pro session and an entitlement read this file cannot make, so
// its half is a literal-source check. That check is what fails the moment a call site stops calling the rule, which is
// the regression it exists for - it does not prove the handler runs it, and it does not claim to.
describe("every surface that prints a number scores the posting body, not the row as read", () => {
  const surfaces: Array<[string, string]> = [
    ["src/app/api/jobs/recommended/route.ts", "hydrateScoreInputRow(row"],
    ["src/app/api/jobs/search/route.ts", "hydrateScoreInputRow(row"],
    ["src/app/api/jobs/pro/route.ts", "scoreInputRow(row"],
    ["src/lib/jobs/deadlineFallback.ts", "scoreInputRow(row"],
    ["src/app/api/jobs/top10/route.ts", "hydrateScoreInputRow(row"],
    ["netlify/functions/jobs-top10.ts", "hydrateScoreInputRow(row"],
  ];

  it.each(surfaces)("%s resolves the body through the one rule", (file, call) => {
    const text = src(file);
    expect(text).toContain("descriptionRead");
    expect(text).toContain(call);
    // And the state the read came to travels on the row it serves, so a card can word a missing body instead of
    // inferring one. Absent means the call site hydrated and then dropped it on the way out.
    expect(text).toContain("descriptionState");
  });
});
