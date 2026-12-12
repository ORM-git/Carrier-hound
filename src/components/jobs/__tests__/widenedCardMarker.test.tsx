// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "#"} {...p}>{children}</a>,
}));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div data-testid="company-logo" /> }));

import JobCardContent from "@/components/jobs/JobCardContent";

const baseJob: any = {
  id: "widened-1",
  title: "Frontend Developer",
  company: "Co",
  location: "Remote",
  salary: "Unlisted",
  category: "engineering",
  remote: true,
  remoteScope: "worldwide",
  country: "US",
  type: "full-time",
  postedAt: new Date().toISOString(),
  skills: [],
};

function renderCard(provenance?: { tier: number; relaxations: string[] }) {
  return render(
    <JobCardContent
      job={{ ...baseJob, ...(provenance ? { tierProvenance: provenance } : {}) }}
      index={0}
      isPro
      salaryVisible
      locationVisible
      isSaved={false}
      matchScore={80}
      cardZeroSkills={false}
      isRecent
      postedRelative="1d ago"
      companyPills={[]}
      locInfo={{ primary: "Remote", extraCount: 0, all: ["Remote"] }}
      jobLevel="Mid"
      formattedJobType="Full-time"
      getTagColorClass={() => ""}
      formatRelativeTime={() => "1d ago"}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
    />
  );
}

afterEach(cleanup);

describe("a widened card never looks like an exact match (owner report, 12 Dec)", () => {
  it("shows the rung that produced it", () => {
    renderCard({ tier: 4, relaxations: ["category"] });
    const markers = screen.getAllByTestId("job-card-widened");
    expect(markers.length).toBeGreaterThan(0);
    for (const marker of markers) {
      expect(marker.textContent).toContain("Related · category");
      expect(marker.getAttribute("title")).toContain("not an exact match");
    }
  });

  it("shows nothing on an exact match", () => {
    renderCard(undefined);
    expect(screen.queryAllByTestId("job-card-widened")).toHaveLength(0);
  });
});
