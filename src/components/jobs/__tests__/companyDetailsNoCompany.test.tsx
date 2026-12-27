// @vitest-environment jsdom
// Row 190: a posting with no company record must say so in the Company tab. Before this, the tab rendered its
// heading and nothing under it - the same picture as a company read that failed - because the only empty-state
// line was guarded by `companyProfile &&`.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

import JobDetailView from "@/components/jobs/JobDetailView";

const base: LiveJob = {
  id: "job-company-190",
  title: "Data Analyst",
  company: "Fixture Analytics",
  location: "Remote UK",
  date: "",
  postedAt: "",
  salary: "",
  category: "data",
  remote: true,
  country: "GB",
  type: "Full-time",
  directSource: true,
  applyUrl: "https://boards.greenhouse.io/fixture/jobs/1",
  skills: ["SQL"],
  description: "Requirements:\n- SQL",
};

const show = (job: Partial<LiveJob>) =>
  render(
    <JobDetailView
      job={{ ...base, ...job } as LiveJob}
      candidate={null}
      user={null}
      isPro
      isSaved={false}
      onSave={() => {}}
      onApply={() => {}}
      onBack={() => {}}
    />,
  );

afterEach(cleanup);

const NO_COMPANY = "Company details are not available for this posting.";

describe("the Company tab of a posting with no company record", () => {
  it("says the posting has no company, instead of opening blank", () => {
    show({ companyId: null, company_id: null, companyProfile: null });
    expect(screen.getByText(NO_COMPANY)).toBeTruthy();
  });

  it("does not say it for a posting that has a company, even before its profile arrives", () => {
    // A row with a link but no profile yet is a read in flight, not a posting without a company. Saying the wrong
    // one of those two things is the bug this cell exists to stop.
    show({ companyId: "co-1", companyProfile: null });
    expect(screen.queryByText(NO_COMPANY)).toBeNull();
  });

  it("does not say it for a posting whose company has facts", () => {
    show({
      companyId: "co-1",
      companyProfile: {
        companyId: "co-1",
        facts: {
          overview: { value: "Fixture builds software for teams.", sourceUrl: "https://fixture.example/about", sourceKind: "official_site", retrievedAt: "2026-12-20T00:00:00Z" },
        },
        leadership: [],
        news: [],
        jobs: { status: "ready", jobs: [] },
        freshness: "fresh",
      } as any,
    });
    expect(screen.queryByText(NO_COMPANY)).toBeNull();
  });
});
