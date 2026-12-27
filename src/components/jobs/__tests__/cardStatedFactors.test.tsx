// @vitest-environment jsdom
// 27 Dec 2026: the card prints how many of the four factors the job actually stated, beside the number it already
// prints, from the row's own breakdown. This cell pins the card's rendering and the count's single source: the number
// is untouched and the phrase comes from shareKeys, so the card and the detail cannot disagree.
import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import JobCardContent from "../JobCardContent";
import { statedFactorsPhrase } from "@/lib/jobs/shareKeys";
import { fixtureJob } from "../../../app/jobs/__tests__/jobsHarness";

afterEach(() => { cleanup(); });

const shares = { skills: 20, experience: 18, seniority: 16, industry: 14 };
const job = (statedFactors?: number) => fixtureJob(1, {
  matchScore: 68,
  matchBreakdown: {
    skills: 60, experience: 60, seniority: 60, industry: 60, recency: 0, shares, floorApplied: false,
    ...(statedFactors === undefined ? {} : { statedFactors }),
  },
});

const renderCard = (statedFactors?: number) =>
  render(
    <JobCardContent
      job={job(statedFactors)}
      index={0}
      isPro
      isSaved={false}
      matchScore={68}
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

describe("the card's stated-factor qualifier", () => {
  it("prints the count beside the number, from the naming module", () => {
    renderCard(2);
    expect(screen.getAllByTestId("card-stated-factors")[0].textContent).toBe(statedFactorsPhrase(2));
    expect(screen.getAllByTestId("card-stated-factors")[0].textContent).toBe("2 of 4 factors");
  });

  it("prints nothing when the row carries no count", () => {
    renderCard(undefined);
    expect(screen.queryAllByTestId("card-stated-factors")).toHaveLength(0);
  });
});
