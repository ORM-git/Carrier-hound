// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import JobCardContent from "../JobCardContent";
import { fixtureJob } from "../../../app/jobs/__tests__/jobsHarness";
import fs from "node:fs";
import path from "node:path";

const card = fs.readFileSync(path.join(__dirname, "..", "JobCardContent.tsx"), "utf8");

afterEach(() => { cleanup(); });

/**
 * The card's score states, one test per cell.
 *
 * Owner, 13 Dec, verbatim: "Score dikhaoo sabka dikhao ... sabka 6 ka 6 mat dikhaoo. only 3 dikhao overall jitna ata
 * he and baki 3 jisme jyada hoane" - then, on seeing seven 0%s in a row on his own Pro page, he asked for those to
 * stop being printed as percentages, which is how the placeholder tile was born.
 *
 * Owner, 14 Dec, verbatim (relayed): "every card carries a score, including Broader match and other-category cards.
 * No card may render without a number." On his own Pro feed that placeholder was the visible defect: 31 of 46 cards
 * read "Not scored yet" because those rows had been scored and came out at exactly 0. A computed 0 is an answer, so
 * it prints 0%. The placeholder is only for a row nobody scored at all.
 *
 * The wire names the two cases: "computed-zero" is a real calculation whose parts all came out empty, "not-computed"
 * is a row the scorer never saw. The card reads that word (scoreIsComputed) instead of inferring it from the number,
 * so "we rated this 0" and "we never rated it" can never be the same rendering again.
 *
 * Guests get no slot at all: with no answers there is no calculation, and a page of 0%s would tell a stranger the
 * site has nothing for them.
 *
 * Off-category rows are not a card state: the relaxation ladder must never produce one, so the card has nothing to
 * say about them. The ladder owns that rule.
 */
const renderCard = (props: Record<string, unknown>) =>
  render(
    <JobCardContent
      job={fixtureJob(1)}
      index={0}
      isPro
      isSaved={false}
      matchScore={null}
      isRecent={false}
      postedRelative={null}
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => "2 days ago"}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
      {...props}
    />
  );

const body = () => document.body.textContent || "";
const slots = () => screen.queryAllByTestId("mobile-card-score").length;

describe("the card's score states", () => {
  it("Pro, real score: prints that number", () => {
    renderCard({ matchScore: 74 });
    expect(slots()).toBeGreaterThan(0);
    expect(body()).toContain("74%");
  });

  it("Pro, relaxed rung row with a score: prints the number and nothing on the card about the widening", () => {
    // Owner, 15 Dec: no pill, no label, no tooltip on a card that is only here because a filter gave way. The number is
    // printed like any other; the provenance stays in the data (tierProvenance on the row, `relaxed` on the response),
    // which is what makes the rule reversible and keeps the widening auditable.
    renderCard({
      job: { ...fixtureJob(1), tierProvenance: { tier: 1, relaxations: ["job_type"] } },
      matchScore: 63,
    });
    expect(body()).toContain("63%");
    expect(body()).not.toContain("Broader match");
    expect(screen.queryByTestId("job-card-relaxed-pill")).toBeNull();
    expect(screen.queryByTestId("job-card-relaxed-note")).toBeNull();
  });

  it("Pro, row nobody scored: a few words where the number goes, never a number", () => {
    renderCard({ matchScore: null });
    expect(body()).toContain("Not scored yet");
    expect(screen.getAllByTestId("card-score-unavailable").length).toBeGreaterThan(0);
    expect(body()).not.toMatch(/\d+%/);
    expect(body()).not.toContain("+Score");
  });

  // Owner, 14 Dec: no card renders without a number. A row the scorer rated at exactly 0 prints 0% - it was scored,
  // and the placeholder said otherwise. This is the assertion that fails if that placeholder ever comes back.
  it("Pro, a score that came out exactly 0: prints 0%, never the placeholder", () => {
    renderCard({ job: { ...fixtureJob(1), scoreBasis: "computed-zero" }, matchScore: 0 });
    expect(slots()).toBeGreaterThan(0);
    expect(body()).toContain("0%");
    expect(body()).not.toContain("Not scored yet");
    expect(screen.queryAllByTestId("card-score-unavailable").length).toBe(0);
    expect(screen.queryAllByTestId("mobile-card-score-unavailable").length).toBe(0);
  });

  // The same number, but the wire says nobody scored it. A 0 the scorer never produced is not a 0% match, so the
  // placeholder is the honest answer there and the basis is what tells the two apart.
  it("Pro, a 0 the wire marks not-computed: the placeholder, not 0%", () => {
    renderCard({ job: { ...fixtureJob(1), scoreBasis: "not-computed" }, matchScore: 0 });
    expect(body()).toContain("Not scored yet");
    expect(body()).not.toMatch(/0%/);
  });

  it("entitlement unknown with a real score: the number still prints", () => {
    renderCard({ matchScore: 74, scoreUnavailable: true });
    expect(slots()).toBeGreaterThan(0);
    expect(body()).toContain("74%");
  });

  it("entitlement unknown with no score: the sentence names the plan, not the job", () => {
    renderCard({ matchScore: null, scoreUnavailable: true });
    expect(body()).toContain("Plan unconfirmed");
    expect(body()).not.toMatch(/\d+%/);
  });

  it("signed-in Free with a score: prints that number", () => {
    renderCard({ isPro: false, signedIn: true, matchScore: 62 });
    expect(body()).toContain("62%");
  });

  it("signed-in Free with no score yet: the honest sentence, never 0", () => {
    renderCard({ isPro: false, signedIn: true, matchScore: null });
    expect(body()).not.toMatch(/\d+%/);
    expect(screen.getAllByTestId("card-score-unavailable").length).toBeGreaterThan(0);
  });

  it("guest: no slot at all - it collapses rather than reading 0%", () => {
    renderCard({ signedIn: false, matchScore: null });
    expect(slots()).toBe(0);
    expect(screen.queryAllByTestId("card-score-unavailable").length).toBe(0);
    expect(body()).not.toMatch(/\d+%/);
    expect(body()).not.toContain("+Score");
  });

  // The verdict under the ring is the second place the same rule lives: it is derived from the same score value
  // (matchTier + MATCH_TIER_CARD_LABEL). A verdict prints only when a score was actually computed, so a slot that says
  // "Not scored yet" can never be sitting above "FAIR MATCH".
  it("a computed score prints its verdict with it", () => {
    // Cutoffs re-derived for MATCH_SCORE_VERSION 13: 74 is the strong boundary now, so this reads STRONG MATCH.
    renderCard({ matchScore: 74 });
    expect(screen.getAllByTestId("card-score-verdict").length).toBeGreaterThan(0);
    expect(body()).toContain("STRONG MATCH");
    renderCard({ matchScore: 73 });
    expect(body()).toContain("GOOD MATCH");
  });

  it("a computed zero prints no verdict at all", () => {
    renderCard({ matchScore: 0 });
    expect(screen.queryAllByTestId("card-score-verdict").length).toBe(0);
    for (const verdict of ["FAIR MATCH", "GOOD MATCH", "STRONG MATCH"]) expect(body()).not.toContain(verdict);
  });

  it("a row nobody scored prints no verdict at all", () => {
    renderCard({ matchScore: null });
    for (const verdict of ["FAIR MATCH", "GOOD MATCH", "STRONG MATCH"]) expect(body()).not.toContain(verdict);
  });

  it("an unconfirmed plan with no score prints no verdict at all", () => {
    renderCard({ matchScore: null, scoreUnavailable: true });
    expect(screen.queryAllByTestId("card-score-verdict").length).toBe(0);
    for (const verdict of ["FAIR MATCH", "GOOD MATCH", "STRONG MATCH"]) expect(body()).not.toContain(verdict);
  });

  it("the card source keeps no prompt and no 0 fallback", () => {
    expect(card).not.toContain("+Score");
    expect(card).not.toContain("matchScore ?? 0");
    expect(card).toContain("const cardScore = matchScore;");
  });
});
