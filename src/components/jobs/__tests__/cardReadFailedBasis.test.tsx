// @vitest-environment jsdom
/**
 * Row 409: the wire can say that a row has no score because the resume read failed (scoreBasis "read-failed"). The card
 * did not read that word, so it told a reader who has a resume to upload one.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import JobCardContent from "@/components/jobs/JobCardContent";
import type { LiveJob } from "@/lib/jobs/service";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const noop = () => {};
function renderCard(scoreBasis: string, scoreDescription?: string) {
  const job = {
    id: "read-failed-1", title: "Growth Marketer", company: "Acme", location: "Pune, India", remoteScope: "onsite",
    salary: "", category: "marketing", country: "IN", type: "Full-time", description: "", skills: [],
    applyUrl: "https://example.test/jobs/1", date: "", directSource: true, scoreBasis,
  } as unknown as LiveJob;
  return render(
    <JobCardContent
      job={job} index={0} isPro={false} isSaved={false} matchScore={null} signedIn resumeMissing isRecent={false}
      postedRelative={null} companyPills={[]} getTagColorClass={() => ""} formatRelativeTime={() => ""}
      handleToggleApplied={noop} handleSaveJob={noop} handleSelectJob={noop} handleLockedAction={noop}
      scoreDescription={scoreDescription}
    />,
  );
}

afterEach(cleanup);

describe("a card whose resume read failed", () => {
  it("does not tell the reader to upload a resume", () => {
    const { container } = renderCard("read-failed");
    expect(container.textContent).not.toMatch(/resume/i);
    expect(screen.getAllByText("Not scored yet").length).toBeGreaterThan(0);
  });

  it("does not say the example sentence either", () => {
    const { container } = renderCard("read-failed", "Example score");
    expect(container.textContent).not.toMatch(/resume/i);
  });

  it("still answers a reader with no resume on a row nobody scored - with the preview badge, not a sentence", () => {
    // Re-cut 29 Dec 2026 on the owner's instruction ("Jidhar preview score he udhar upload your resume mat likho.").
    // The contrast this cell draws with the two above is unchanged: a failed read says nothing, a reader with no resume
    // gets their own state. What carries that state is the preview badge now, not the upload line.
    const { container } = renderCard("not-computed");
    expect(container.querySelector('[data-testid="card-score-preview"]')).toBeTruthy();
    expect(container.textContent).not.toContain("Upload your resume to see the score.");
  });
});
