// @vitest-environment jsdom
/**
 * Owner, 14 Dec, on a live card: "Isme likho ki upload your resume to get the score."
 *
 * The empty-score state used to be a dead end: the ring said "Not scored yet" and nothing on the card told the reader
 * what would change it. This is a reader with no resume, not a failure, and it is the same state a free reader sees.
 *
 * The rules these pin: the line appears only for a signed-in reader with no resume on a row the scorer never saw; it
 * is a full sentence in the card body, never truncated; a row that was scored (a real 0 included) and an unknown plan
 * keep their own state, because a resume cannot change either.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import JobCardContent from "@/components/jobs/JobCardContent";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const PROMPT = "Upload your resume to get the score.";

const base = {
  id: "resume-1",
  title: "Growth Marketer",
  company: "OpenAI",
  location: "Bengaluru, India",
  remote: false,
  remoteScope: "onsite",
  salary: "",
  category: "marketing",
  country: "IN",
  type: "Full-time",
  description: "",
  skills: [],
  applyUrl: "https://example.test/jobs/1",
  date: "",
  directSource: true,
  scoreBasis: "not-computed",
} as unknown as LiveJob;

function renderCard(overrides: Record<string, unknown> = {}, job: LiveJob = base) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro={false}
      isSaved={false}
      matchScore={null}
      signedIn
      isRecent={false}
      postedRelative={null}
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => ""}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
      {...overrides}
    />,
  );
}

afterEach(cleanup);

describe("the empty-score card tells a reader with no resume what to do", () => {
  it("shows the sentence on a row nobody scored, and keeps the short state in the ring", () => {
    const { container } = renderCard({ resumeMissing: true });
    expect(screen.getAllByText(PROMPT).length).toBeGreaterThan(0);
    // The ring keeps a short state; it does not carry the instruction.
    expect(screen.getAllByText("Not scored yet").length).toBeGreaterThan(0);
    // The sentence is one unbroken line of text, never cut with an ellipsis by the markup itself.
    const line = container.querySelector('[data-testid="card-resume-prompt"]');
    expect(line).toBeTruthy();
    expect(line!.textContent?.trim()).toBe(PROMPT);
  });

  /* Owner report, 20 Dec: a Free feed with the demo's example score on the first card read as broken, because the
     cards below it said "Not scored yet" and "Upload your resume to get the score" beside a percentage. While the
     example framing is on screen the empty slot names the true state instead of a failure. Fails against the copy
     that printed the failure sentence on every unscored card. */
  it("names the resume, not a failure, while the example score is on the page", () => {
    renderCard({
      resumeMissing: true,
      scoreDescription: "Example score: what your match will look like once your resume is in.",
    });
    expect(screen.getAllByText("Score needs your resume").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Add your resume for your own score.").length).toBeGreaterThan(0);
    expect(screen.queryByText("Not scored yet")).toBeNull();
    expect(screen.queryByText(PROMPT)).toBeNull();
  });

  /* The boundary: past the demo there is no example on the page, so the original sentence is the accurate one and
     must not move. */
  it("keeps the original failure-free sentence when no example score is on the page", () => {
    renderCard({ resumeMissing: true });
    expect(screen.getAllByText("Not scored yet").length).toBeGreaterThan(0);
    expect(screen.getAllByText(PROMPT).length).toBeGreaterThan(0);
    expect(screen.queryByText("Score needs your resume")).toBeNull();
  });

  it("says nothing to a reader who has a resume", () => {
    renderCard({ resumeMissing: false });
    expect(screen.queryByText(PROMPT)).toBeNull();
  });

  it("does not prompt over a real score, including a computed zero", () => {
    renderCard({ resumeMissing: true, matchScore: 0 }, { ...base, scoreBasis: "computed-zero" } as LiveJob);
    expect(screen.queryByText(PROMPT)).toBeNull();
    // A computed zero is an answer: the card draws the ring, not the placeholder the prompt belongs to.
    expect(screen.queryByText("Not scored yet")).toBeNull();
  });

  it("leaves the unknown-plan state alone: a resume cannot confirm a plan", () => {
    renderCard({ resumeMissing: true, scoreUnavailable: true });
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(screen.getAllByText("Plan unconfirmed").length).toBeGreaterThan(0);
  });
});
