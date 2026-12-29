// @vitest-environment jsdom
// Owner, 28 Dec 2026: "preview score ko bhi ese round me rakho and 'upload your resume to see the score' uskoo hata doo
// uskoo niche dikhaoo jiska blurred he" - the round badge reaches the phone card, the label says PREVIEW SCORE the way
// the laptop panel does, and his line sits below the badge instead of in the card body.
//
// The duplicate is the whole risk: the body chip and the badge line carry the same sentence and the same testid, so a
// gate that lets both render shows a free reader the same instruction twice, one of them under a badge that already
// answered the question.
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("next/link", () => ({
  // next/link renders a real anchor with a real href; the fallback is a real route, not "#", so the fixture does not
  // trip jsx-a11y/anchor-is-valid on a stand-in for a link the component actually draws.
  default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "/jobs"} {...p}>{children}</a>,
}));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div data-testid="company-logo" /> }));

import JobCardContent from "@/components/jobs/JobCardContent";

const job: any = {
  id: "card-1",
  title: "Analyst",
  company: "Co",
  location: "Remote",
  salary: "$120k",
  category: "engineering",
  remote: true,
  remoteScope: "worldwide",
  country: "US",
  type: "full-time",
  postedAt: new Date().toISOString(),
  skills: [],
};

function renderCard(overrides: Record<string, any> = {}) {
  return render(
    <JobCardContent
      job={job}
      index={2}
      isPro={false}
      isSaved={false}
      matchScore={null as any}
      isRecent={false}
      postedRelative="1d ago"
      signedIn
      resumeMissing
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => "1d ago"}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
      {...overrides}
    />
  );
}

afterEach(cleanup);

describe("the phone card's preview score", () => {
  it("a Free card shows the round badge and the PREVIEW SCORE label, and no line beside them", () => {
    // Re-cut 29 Dec 2026 on the owner's instruction, verbatim: "Jidhar preview score he udhar upload your resume mat
    // likho." The badge and the label are untouched; the line that sat below the badge is gone from the phone card.
    renderCard();
    const badge = screen.getByTestId("mobile-card-score-preview");
    // The round badge itself, drawn by the card's own gauge.
    expect(badge.querySelector("svg")).toBeTruthy();
    // The label the laptop panel carries, same words, same testid.
    expect(within(badge).getByTestId("card-score-verdict").textContent).toBe("PREVIEW SCORE");
    // Nothing asks for a resume beside the number any more - inside the badge or below it.
    expect(within(badge).queryByTestId("card-resume-prompt-mobile")).toBeNull();
    expect(screen.queryAllByTestId("card-resume-prompt-mobile")).toHaveLength(0);
    expect(screen.queryByText("Upload your resume to see the score.")).toBeNull();
  });

  it("a Pro card shows neither the badge nor the label, and its score slot carries the resume sentence", () => {
    // Re-cut 29 Dec 2026 (owner: "If nhi he to wahan likhdo"): a Pro reader with no resume gets no preview badge and
    // no PREVIEW SCORE label - unchanged - and the phone's score slot itself now carries the sentence, in place of
    // "Not scored yet", rather than the fact-chip row below.
    renderCard({ isPro: true });
    expect(screen.queryByTestId("mobile-card-score-preview")).toBeNull();
    expect(screen.queryByTestId("card-score-verdict")).toBeNull();
    const slot = screen.getByTestId("mobile-card-score-unavailable");
    expect(slot.getAttribute("data-state")).toBe("resume-prompt");
    expect(slot.textContent?.trim()).toBe("Upload your resume to see the score.");
    expect(screen.queryByTestId("card-resume-prompt-mobile")).toBeNull();
    expect(screen.queryByText("Not scored yet")).toBeNull();
  });

  it("a phone card that carries a computed score is unchanged", () => {
    renderCard({ resumeMissing: false, matchScore: 82, scoreBasis: "computed" });
    expect(screen.queryByTestId("mobile-card-score-preview")).toBeNull();
    const scored = screen.getByTestId("mobile-card-score");
    // The band label is the scored card's own, and it is still the scored card's - not the preview's.
    expect(within(scored).getByTestId("mobile-card-score-band").textContent).not.toBe("PREVIEW SCORE");
    expect(screen.queryByTestId("card-resume-prompt-mobile")).toBeNull();
  });
});
