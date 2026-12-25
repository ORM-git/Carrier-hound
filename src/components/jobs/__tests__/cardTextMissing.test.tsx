// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "#"} {...p}>{children}</a>,
}));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div data-testid="company-logo" /> }));

import JobCardContent from "@/components/jobs/JobCardContent";

// A row scored over no posting text must not print its number. The number is real (77 here) and still ranks the row,
// but a blind row measures HIGHER than the same row with its text - 77 against 89 measured - so printing it promises a
// match the detail withdraws on open. Main, 24 Dec: the card says "Limited info" instead, and the resume prompt is
// suppressed, because a resume cannot make an unreadable posting readable.
const base: any = {
  id: "card-1", title: "Analyst", company: "Co", location: "Remote", salary: "$120k", category: "engineering",
  remote: true, remoteScope: "worldwide", country: "US", type: "full-time",
  postedAt: new Date().toISOString(), skills: [],
};

function renderCard(job: any, matchScore: number | null, resumeMissing = false) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro={false}
      salaryVisible={false}
      locationVisible={false}
      isSaved={false}
      matchScore={matchScore}
      isRecent
      postedRelative="1d ago"
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => "1d ago"}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
      signedIn
      resumeMissing={resumeMissing}
    />
  );
}

afterEach(cleanup);

describe("a row scored without its text", () => {
  it("says Limited info and prints no percentage", () => {
    renderCard({ ...base, scoreBasis: "text-missing" }, 77);
    // The card renders its label in both the mobile and the desktop layout, so both are in the DOM.
    expect(screen.getAllByText("Limited info").length).toBeGreaterThan(0);
    expect(screen.queryByText("77%")).toBeNull();
  });

  it("does not tell the reader to upload a resume, which cannot make an unreadable posting readable", () => {
    renderCard({ ...base, scoreBasis: "text-missing" }, 77, true);
    expect(screen.queryByText("Upload your resume to get the score")).toBeNull();
    expect(screen.getAllByText("Limited info").length).toBeGreaterThan(0);
  });

  it("a computed row still prints its number, so the label did not become the new default", () => {
    renderCard({ ...base, scoreBasis: "computed" }, 77);
    expect(screen.queryByText("Limited info")).toBeNull();
  });
});
