// @vitest-environment jsdom
// A card whose role part is zero is not a good match.
//
// Audit, 13 Dec (signed-in Pro, Design & UX list): a BrowserStack "Engineering Manager" card read "73% GOOD MATCH"
// while its own breakdown said Role 0%, Location 83%, Level 0%, Job type 100%, Recency 50%. The label was composed
// entirely of location, job type and recency, and the one dimension the reader filtered on was zero. The label now
// follows the role part; a role-zero row claims no tier, and the wording that replaces it is the owner's to choose.
import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import JobCardContent from "../JobCardContent";
import { fixtureJob } from "../../../app/jobs/__tests__/jobsHarness";
import { matchTierForRow } from "@/lib/jobs/matchLabel";

afterEach(() => { cleanup(); });

const breakdown = (role: number) => ({ role, location: 83, level: 0, jobType: 100, recency: 50 });

const renderCard = (props: Record<string, unknown>) =>
  render(
    <JobCardContent
      job={fixtureJob(1)}
      index={0}
      isPro
      isSaved={false}
      matchScore={73}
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

describe("the match label follows the role part, not the total", () => {
  it("role 0 at 73% says Different role, never a tier", () => {
    const { unmount } = renderCard({ job: { ...fixtureJob(1), matchBreakdown: breakdown(0) } });
    expect(document.body.textContent).not.toContain("GOOD MATCH");
    expect(document.body.textContent).not.toContain("STRONG MATCH");
    expect(screen.getAllByText("Different role").length).toBeGreaterThan(0);
    unmount();
  });

  it("the same 73% with a real role part keeps its label", () => {
    const { unmount } = renderCard({ job: { ...fixtureJob(1), matchBreakdown: breakdown(40) } });
    expect(screen.getAllByText("GOOD MATCH").length).toBeGreaterThan(0);
    unmount();
  });

  it("the gate is the role part alone", () => {
    expect(matchTierForRow(73, 0)).toBeNull();
    expect(matchTierForRow(73, 1)).toBe("good");
    expect(matchTierForRow(73, undefined)).toBe("good");
    expect(matchTierForRow(88, 0)).toBeNull();
  });
});
