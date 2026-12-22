// @vitest-environment jsdom
// Owner report, 10 Dec: 50% FAIR MATCH above Role 0, Location 0, Level 0, Job type 0, Recency 0. The 50 is the 9 Dec
// floor and stays; the five zeros were a fit that found nothing and must not be drawn under it, for Pro and Free
// alike. The masked tile row for locked viewers is a different block and is left alone.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import type { CandidateProfile } from "@/lib/resume/types";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));

import JobDetailView from "@/components/jobs/JobDetailView";

const base: LiveJob = {
  id: "job-zero-1", title: "Senior Data Analyst", company: "Fixture Analytics", location: "Remote UK",
  date: "", postedAt: "", salary: "", category: "data", remote: true, country: "GB", type: "Full-time",
  directSource: true, applyUrl: "https://example.com/j/1", skills: [], description: "",
};
const zeroJob: LiveJob = {
  ...base,
  matchScore: 50,
  matchBreakdown: { skills: 0, experience: 0, seniority: 0, industry: 0, recency: 0 },
};
const realJob: LiveJob = {
  ...base,
  matchScore: 99,
  matchBreakdown: { skills: 100, experience: 100, seniority: 100, industry: 80, recency: 0 },
};
// A Free viewer only reaches the match card when the row carries the server's non-paid-input score, so the Free case
// needs a real .f. revision or it asserts nothing: without it scoreState never reaches ready and no card renders.
const freeZeroJob: LiveJob = { ...zeroJob, scoreRevision: "2026-12-01.f.3" };
const freeRealJob: LiveJob = { ...realJob, scoreRevision: "2026-12-01.f.3" };
const candidate: CandidateProfile = {
  name: "A", email: "", phone: "", headline: "Data Analyst", summary: "", skills: ["SQL"],
  experience: [], education: [], certifications: [],
  confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
};
const noop = () => {};
// The report's Free case: a Free viewer whose resume is not confirmed still gets the preference parts (that is the
// `!hasConfirmedResume` arm of prefParts), and those were the zeros on screen.
const unconfirmed: CandidateProfile = { ...candidate, confirmedAt: "" };
const detail = (job: LiveJob, isPro: boolean, cand: CandidateProfile = candidate) => (
  <JobDetailView job={job} candidate={cand} user={null} isPro={isPro} isSaved={false} onSave={noop} onApply={noop} onBack={noop} />
);
afterEach(cleanup);

describe("an empty breakdown is not drawn", () => {
  it("Pro: no five-zero bars under the floored total", () => {
    render(detail(zeroJob, true));
    expect(screen.queryByTestId("desktop-pref-subscores")).toBeNull();
  });

  it("Free with a real .f. score and an unconfirmed resume: the same, because the zeros are the same measurement", () => {
    render(detail(freeZeroJob, false, unconfirmed));
    // The card is on screen at all, so this case exercises the gate rather than asserting on nothing.
    // The panel is on screen at all, so this exercises the gate rather than asserting on nothing. The phone prints the
    // ring and the basis line for this row instead of a "Match Score" heading (13 Dec), so assert the panel, not a title.
    expect(screen.queryByTestId("desktop-match-score")).not.toBeNull();
    expect(screen.queryByTestId("mobile-score-basis")).not.toBeNull();
    expect(screen.queryByTestId("desktop-pref-subscores")).toBeNull();
    expect(screen.queryByTestId("mobile-pref-score")).toBeNull();
  });

  it("a breakdown with real parts still renders, desktop and mobile", () => {
    render(detail(realJob, true));
    expect(screen.queryByTestId("desktop-pref-subscores")).not.toBeNull();
    expect(screen.queryByTestId("mobile-pref-score")).not.toBeNull();
    // Owner, 14 Dec (second shape): the tiles are the resume's four parts, not the preference filters - and always
    // four, whatever their size. Industry was the fourth of the "top three" before; it has its own tile now.
    for (const label of ["Skills", "Experience", "Seniority", "Industry"]) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(screen.queryAllByText("Role").length).toBe(0);
    expect(screen.queryAllByText("Location").length).toBe(0);
  });

  it("draws the shares the card draws, and marks a credited one (owner, 21 Dec, option (a))", () => {
    // The panel and the card are one arithmetic: each bar is the part's share of the number above it, so the four bars
    // add up to the headline, and a part the posting does not state is drawn as credit rather than as a measurement.
    const sharedJob: LiveJob = {
      ...base,
      matchScore: 61,
      matchBreakdown: { skills: 100, experience: 100, seniority: 100, industry: 0, recency: 0, shares: { skills: 30, experience: 20, seniority: 11, industry: 0 }, credited: { industry: true } },
    };
    render(detail(sharedJob, true));
    const bars = screen.getAllByRole("progressbar").filter((el) => /sub-score$/.test(el.getAttribute("aria-label") || ""));
    expect(bars.length).toBe(4);
    const shown = bars.map((el) => Number(el.getAttribute("aria-valuenow")));
    // The bars add up to the number, which is the whole point of the change.
    expect(shown.reduce((n, v) => n + v, 0)).toBe(sharedJob.matchScore);
    // And the credited part is marked as credit, not drawn as a measurement.
    const industryBar = bars.find((el) => (el.getAttribute("aria-label") || "").startsWith("Industry"));
    expect(industryBar?.querySelector("[data-credited='true']")).not.toBeNull();
    const skillsBar = bars.find((el) => (el.getAttribute("aria-label") || "").startsWith("Skills"));
    expect(skillsBar?.querySelector("[data-credited='true']")).toBeNull();
  });

  it("states the floor when the number is the minimum rather than the measured sum (owner, 21 Dec)", () => {
    // A row whose parts add up to 16 prints 35. The card has to say the number is a minimum, or the reader is shown a
    // floor as though the parts had added up to it - and an unstated floor is what would invert the order.
    const floored: LiveJob = {
      ...base,
      matchScore: 35,
      matchBreakdown: { skills: 0, experience: 0, seniority: 0, industry: 16, recency: 0, shares: { skills: 0, experience: 0, seniority: 0, industry: 16 }, floorApplied: true },
    };
    render(detail(floored, true));
    expect(screen.queryByTestId("desktop-match-score-floor")).not.toBeNull();
    cleanup();
    // And a number that is its own sum carries no such mark.
    render(detail(realJob, true));
    expect(screen.queryByTestId("desktop-match-score-floor")).toBeNull();
  });

  it("the mobile tile row is suppressed for Pro too", () => {
    render(detail(zeroJob, true));
    expect(screen.queryByTestId("mobile-pref-score")).toBeNull();
  });

  it("the mobile tile row still renders for Free with real parts", () => {
    render(detail(freeRealJob, false, unconfirmed));
    expect(screen.queryByTestId("mobile-pref-score")).not.toBeNull();
  });
});
