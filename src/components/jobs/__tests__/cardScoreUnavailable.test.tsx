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
 * he and baki 3 jisme jyada hoane" - then, on seeing seven 0%s in a row on his own Pro page: the card never prints 0.
 * A computed 0 and a placeholder 0 are the same thing to a reader, and a row the scoring had nothing to say about is
 * not worth a percentage. So a row with no score and a row that scored exactly 0 both print the honest sentence, and
 * the row's own scoreBasis on the wire ("computed" / "computed-zero" / "not-computed") is what tells them apart after
 * the fact. Guests get no slot at all: with no answers there is no calculation, and a page of 0%s would tell a
 * stranger the site has nothing for them.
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
      cardZeroSkills={false}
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

  it("Pro, relaxed rung row with a score: prints the number and keeps the Broader match pill", () => {
    renderCard({
      job: { ...fixtureJob(1), tierProvenance: { tier: 1, relaxations: ["job_type"] } },
      matchScore: 63,
    });
    expect(body()).toContain("63%");
    expect(body()).toContain("Broader match");
  });

  it("Pro, row nobody scored: a few words where the number goes, never a number", () => {
    renderCard({ matchScore: null });
    expect(body()).toContain("Not scored yet");
    expect(screen.getAllByTestId("card-score-unavailable").length).toBeGreaterThan(0);
    expect(body()).not.toMatch(/\d+%/);
    expect(body()).not.toContain("+Score");
  });

  it("Pro, a score that came out exactly 0: the same few words, never 0%", () => {
    renderCard({ matchScore: 0 });
    expect(body()).toContain("Not scored yet");
    expect(body()).not.toMatch(/0%/);
    expect(screen.getAllByTestId("card-score-unavailable").length).toBeGreaterThan(0);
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
    renderCard({ matchScore: 74 });
    expect(screen.getAllByTestId("card-score-verdict").length).toBeGreaterThan(0);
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
