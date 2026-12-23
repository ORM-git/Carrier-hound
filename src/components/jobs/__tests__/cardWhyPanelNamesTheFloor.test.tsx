// @vitest-environment jsdom
// Live walk, 23 Dec 2026: a floored card (Rubrik, Specialist Sales Engineer Cloud India) read 35% FAIR MATCH with a
// small MINIMUM under it, and its own "Why this job is a match" panel listed skills 6%, experience 1%, seniority 1%,
// industry 0% - parts that add up to 8. A normal card reconciles exactly (Videographer 46% = 15 + 25 + 6 + 0). The
// floor is deliberate and stays; the panel now says which number it is describing, or a reader who opens it to
// understand 35 finds arithmetic that disagrees with it and no explanation.
import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import JobCardContent from "../JobCardContent";
import { fixtureJob } from "../../../app/jobs/__tests__/jobsHarness";

afterEach(() => { cleanup(); });

const floored = (score: number, shares: { skills: number; experience: number; seniority: number; industry: number }) =>
  fixtureJob(1, {
    matchScore: score,
    matchBreakdown: {
      skills: shares.skills, experience: shares.experience, seniority: shares.seniority, industry: shares.industry,
      recency: 0, shares, floorApplied: true,
    },
  });

const normal = (score: number, shares: { skills: number; experience: number; seniority: number; industry: number }) =>
  fixtureJob(1, {
    matchScore: score,
    matchBreakdown: {
      skills: shares.skills, experience: shares.experience, seniority: shares.seniority, industry: shares.industry,
      recency: 0, shares, floorApplied: false,
    },
  });

const renderCard = (job: ReturnType<typeof fixtureJob>, score: number) =>
  render(
    <JobCardContent
      job={job}
      index={0}
      isPro
      isSaved={false}
      matchScore={score}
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
    />
  );

const openPanel = () => {
  const triggers = screen.getAllByText("Why this job is a match");
  fireEvent.click(triggers[0]);
};

// The card renders its desktop and its phone layout from one block, so both panels are in the document. Read the
// first one - the desktop panel - and never count across the two, or every bar is counted twice.
const panel = () => document.querySelectorAll('[data-testid="card-why-match"]')[0] as HTMLElement;
const barValues = () =>
  (Array.from(panel().querySelectorAll("span[style]")) as HTMLElement[]).map((el) =>
    Number((el.style.width || "0").replace("%", "")),
  );

describe("a floored card's panel says the number is a minimum", () => {
  it("names the floor and the measured sum the parts actually make", () => {
    // The walk's own numbers: 35 shown, parts 6 + 1 + 1 + 0.
    renderCard(floored(35, { skills: 6, experience: 1, seniority: 1, industry: 0 }), 35);
    openPanel();
    const line = panel().querySelector('[data-testid="card-why-floor"]');
    expect(line?.textContent).toBe("35% is the minimum we show; these parts measure 8%.");
    // And the parts really do add up to the number the sentence names, so the line cannot drift from the bars.
    expect(barValues().reduce((n, v) => n + v, 0)).toBe(8);
  });
});

describe("a normal card's panel is unchanged", () => {
  it("carries no floor line and its parts still add up to the badge", () => {
    // The walk's reconciling card: 46% shown, parts 15 + 25 + 6 + 0.
    renderCard(normal(46, { skills: 15, experience: 25, seniority: 6, industry: 0 }), 46);
    openPanel();
    expect(panel().querySelector('[data-testid="card-why-floor"]')).toBeNull();
    expect(barValues().reduce((n, v) => n + v, 0)).toBe(46);
  });
});
