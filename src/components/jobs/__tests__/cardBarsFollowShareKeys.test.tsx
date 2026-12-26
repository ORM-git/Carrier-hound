// @vitest-environment jsdom
// 26 Dec 2026: the scorer began recording the title's credit as a share of its own (`role`). The card and the panel
// iterated a hand-written four-key list, so on those rows the bars summed to less than the number above them - the
// defect the share model was introduced on 21 Dec to remove. Both surfaces now iterate SHARE_KEYS, and this cell reds
// if a rendered bar count and the share key count ever disagree again.
import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import JobCardContent from "../JobCardContent";
import { SHARE_KEYS } from "@/lib/jobs/displayScore";
import { fixtureJob } from "../../../app/jobs/__tests__/jobsHarness";

afterEach(() => { cleanup(); });

const shares = { skills: 10, experience: 8, seniority: 6, industry: 0, role: 12 };

const job = fixtureJob(1, {
  matchScore: 36,
  matchBreakdown: {
    skills: shares.skills, experience: shares.experience, seniority: shares.seniority, industry: shares.industry,
    recency: 0, shares, floorApplied: false,
  },
});

const renderCard = () =>
  render(
    <JobCardContent
      job={job}
      index={0}
      isPro
      isSaved={false}
      matchScore={36}
      isRecent={false}
      postedRelative={null}
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => "2 days ago"}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
    />
  );

const panel = () => document.querySelectorAll('[data-testid="card-why-match"]')[0] as HTMLElement;
const barLabels = () => (Array.from(panel().querySelectorAll("span.w-\\[112px\\]")) as HTMLElement[]).map((el) => el.textContent);
const barValues = () =>
  (Array.from(panel().querySelectorAll("span[style]")) as HTMLElement[]).map((el) => Number((el.style.width || "0").replace("%", "")));

describe("the card draws one bar per share", () => {
  it("a row carrying the title's credit draws five bars and they add up to the number", () => {
    renderCard();
    fireEvent.click(screen.getAllByText("Why this job is a match")[0]);
    expect(barLabels()).toEqual(["Skills", "Experience", "Seniority", "Industry", "Role"]);
    expect(barValues()).toEqual([10, 8, 6, 0, 12]);
    expect(barValues().reduce((n, v) => n + v, 0)).toBe(36);
  });

  it("the drawn bar count is the share key count, so a share the scorer records cannot go undrawn", () => {
    renderCard();
    fireEvent.click(screen.getAllByText("Why this job is a match")[0]);
    expect(barLabels()).toHaveLength(SHARE_KEYS.length);
    expect(SHARE_KEYS).toContain("role");
  });
});
