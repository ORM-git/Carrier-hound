// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureJob } from "../../../app/jobs/__tests__/jobsHarness";

vi.mock("@/lib/jobs/equalWeightScore", async (original) => ({ ...(await original<any>()), EQUAL_WEIGHT_SCORE: true }));
import JobCardContent from "../JobCardContent";

afterEach(() => { cleanup(); });

describe("the card's why-match line with the equal-weight switch on", () => {
  it("says what matched, from the parts, above the same bars", () => {
    const job = fixtureJob(1, {
      matchScore: 65,
      matchBreakdown: { skills: 60, experience: 100, seniority: 100, industry: 0, recency: 0, shares: { skills: 15, experience: 25, seniority: 25, industry: 0 } },
    });
    const noop = () => {};
    render(<JobCardContent job={job} index={0} isPro isSaved={false} matchScore={65} isRecent={false} postedRelative={null} companyPills={[]}
      getTagColorClass={() => ""} formatRelativeTime={() => ""} handleToggleApplied={noop} handleSaveJob={noop} handleSelectJob={noop} handleLockedAction={noop} />);
    fireEvent.click(screen.getAllByText("Why this job is a match")[0]);
    const panel = screen.getAllByTestId("card-why-match")[0];
    expect(panel.textContent).toContain("You fully match its experience and level. You partly match its skills (60%). You do not match its field.");
    expect(panel.textContent).toContain("Skills15%");
  });
});
