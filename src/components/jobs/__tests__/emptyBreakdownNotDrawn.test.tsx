// @vitest-environment jsdom
// Owner, 15 Dec (via main): a card that matched nothing used to show the number and a sentence with no parts at all, so a
// reader could not see which parts did not count. The four parts now stay on screen at their real values with the reason
// under them - four zeros and why is more use than a sentence alone. The masked tile row for locked viewers is a
// different block and is left alone.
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
  it("Pro: the four parts are drawn at their real zeros, with the basis line under them", () => {
    render(detail(zeroJob, true));
    const parts = screen.getByTestId("desktop-pref-subscores");
    for (const label of ["Skills", "Experience", "Seniority", "Industry"]) expect(parts.textContent).toContain(label);
    expect(parts.textContent).toContain("0%");
    expect(screen.getByTestId("desktop-score-basis")).not.toBeNull();
  });

  it("Free with a real .f. score and an unconfirmed resume: the same, because the zeros are the same measurement", () => {
    render(detail(freeZeroJob, false, unconfirmed));
    // The card is on screen at all, so this case exercises the gate rather than asserting on nothing.
    // The panel is on screen at all, so this exercises the gate rather than asserting on nothing. The phone prints the
    // ring and the basis line for this row instead of a "Match Score" heading (13 Dec), so assert the panel, not a title.
    expect(screen.queryByTestId("desktop-match-score")).not.toBeNull();
    expect(screen.queryByTestId("mobile-score-basis")).not.toBeNull();
    expect(screen.queryByTestId("desktop-pref-subscores")).not.toBeNull();
    expect(screen.queryByTestId("mobile-pref-score")).not.toBeNull();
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

  it("the mobile tile row is drawn for Pro too, with the same zeros", () => {
    render(detail(zeroJob, true));
    expect(screen.queryByTestId("mobile-pref-score")).not.toBeNull();
  });

  it("the mobile tile row still renders for Free with real parts", () => {
    render(detail(freeRealJob, false, unconfirmed));
    expect(screen.queryByTestId("mobile-pref-score")).not.toBeNull();
  });
});
