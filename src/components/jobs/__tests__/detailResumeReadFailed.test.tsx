// @vitest-environment jsdom
/** Row 409: the job detail draws from the same resume state as the card, so a failed read must not prompt there either. */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import JobDetailView from "@/components/jobs/JobDetailView";
import type { LiveJob } from "@/lib/jobs/service";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const noop = () => {};
const show = (matchScore: number | null) =>
  render(
    <JobDetailView
      job={{
        id: "d-1", title: "Data Analyst", company: "Acme", location: "Remote UK", date: "", postedAt: "", salary: "",
        category: "data", remote: true, country: "GB", type: "Full-time", directSource: true, skills: ["SQL"],
        applyUrl: "https://example.test/jobs/1", description: "Build dashboards with SQL.", matchScore,
      } as unknown as LiveJob}
      candidate={null} user={null} isPro isSaved={false} onSave={noop} onApply={noop} onBack={noop} resumeState="failed"
    />,
  );

afterEach(cleanup);

describe("the detail of a reader whose resume read failed", () => {
  it("says that match details are not available, and does not ask for a resume", () => {
    show(null);
    expect(screen.getByTestId("mobile-match-resume-prompt").getAttribute("data-state")).toBe("unavailable");
    expect(screen.getByTestId("desktop-match-state").getAttribute("data-state")).toBe("unavailable");
    expect(document.body.textContent).not.toMatch(/upload your resume/i);
  });

  it("keeps a score that the server sent, with no nudge under it", () => {
    show(64);
    expect(document.body.textContent).toContain("64");
    expect(document.body.textContent).not.toMatch(/upload your resume/i);
  });
});
