// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import JobCardContent from "../JobCardContent";
import { fixtureJob } from "../../../app/jobs/__tests__/jobsHarness";
import { MATCH_TIER_CARD_LABEL, matchTier } from "@/lib/jobs/matchLabel";

afterEach(() => { cleanup(); });

/**
 * Owner report, 14 Dec, on a live capture: the first card read "34% EXPERIENCE MATCH" and the second read "34% FAIR
 * MATCH" in the same list, and every card on a deep page read "EXPERIENCE MATCH".
 *
 * "EXPERIENCE MATCH" was a branch of the card's verdict: when the row's fit diagnostics reported no matched skills,
 * the card printed that instead of the tier label. So one number carried two labels depending on a fact the ring does
 * not show, which is the defect the single tier table in matchLabel.ts exists to prevent.
 *
 * The verdict now derives from the score and nothing else. The skills fact belongs to the breakdown, not to the band.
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

const verdict = () => screen.queryAllByTestId("card-score-verdict").map((n) => n.textContent);

describe("one score, one verdict", () => {
  it("every score prints the label its own tier gives it", () => {
    for (const score of [34, 34, 59, 60, 79, 80, 95]) {
      cleanup();
      renderCard({ matchScore: score });
      const tier = matchTier(score)!;
      expect(verdict(), `score ${score}`).toEqual([MATCH_TIER_CARD_LABEL[tier]]);
    }
  });

  it("the same number never prints two different verdicts, whatever else the row is", () => {
    // 34% is the number from the report. Whatever the row's skills did, the band is the band.
    const labels = new Set<string>();
    for (const job of [fixtureJob(1), fixtureJob(2), { ...fixtureJob(3), skills: [] }]) {
      cleanup();
      renderCard({ job, matchScore: 34 });
      labels.add(verdict().join("|"));
    }
    expect([...labels]).toEqual(["FAIR MATCH"]);
  });

  it("the card has no second verdict branch to fall into", () => {
    // The regression this pins is a string that exists only on one branch of the card. If someone reintroduces a
    // verdict that is not derived from the score, this fails before the screenshot does.
    const source = fs.readFileSync(path.join(__dirname, "..", "JobCardContent.tsx"), "utf8");
    expect(source).not.toContain("EXPERIENCE MATCH");
    expect(source).not.toContain("cardZeroSkills");
  });
});
