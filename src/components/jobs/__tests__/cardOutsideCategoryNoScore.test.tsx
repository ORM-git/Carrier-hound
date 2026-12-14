// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import JobCardContent from "../JobCardContent";
import { fixtureJob } from "../../../app/jobs/__tests__/jobsHarness";

afterEach(() => { cleanup(); });

/**
 * Owner, 14 Dec, on the design + part-time list: an off-category row at 58% sat above a design row at 32%, printing a
 * score of its own. His rule for those rows: "prints no score at all. Not a lower score, none."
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

describe("a row outside the picked category prints no score", () => {
  it("renders no number, no ring and no band label", () => {
    renderCard({ matchScore: 58, scoreHidden: true });
    expect(screen.queryAllByTestId("card-score-verdict")).toHaveLength(0);
    expect(screen.queryAllByTestId("mobile-card-score")).toHaveLength(0);
    expect(screen.queryAllByTestId("card-score-unavailable")).toHaveLength(0);
    expect(body()).not.toContain("58");
    for (const label of ["FAIR MATCH", "GOOD MATCH", "STRONG MATCH", "Not scored yet"]) {
      expect(body()).not.toContain(label);
    }
  });

  it("still prints the score on a row that is in the category", () => {
    renderCard({ matchScore: 58 });
    expect(screen.queryAllByTestId("card-score-verdict").length).toBeGreaterThan(0);
  });

  it("the jobs page draws the boundary and hides the score past it", () => {
    const page = fs.readFileSync(path.join(__dirname, "..", "..", "..", "app", "jobs", "page.tsx"), "utf8");
    expect(page).toContain('data-testid="category-boundary"');
    expect(page).toContain("More jobs outside");
    expect(page).toContain("scoreHidden={outsideCategory}");
    // The divider is drawn only where a boundary exists: the split reports -1 when nothing was relaxed and when no
    // category was picked, and the element is gated on that index, so an all-exact list and a guest with no category
    // both render no divider.
    expect(page).toContain("index === categorySplit.firstRelaxedIndex &&");
    expect(page).toContain("splitByExactCategory(listedJobs, selectedCategory)");
  });
});
