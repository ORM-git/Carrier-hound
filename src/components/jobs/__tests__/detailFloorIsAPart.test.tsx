// @vitest-environment jsdom
// Owner, 25 Dec 2026 ("floor as a part, decided"): 11 of 24 live detail pages printed 35 over parts that summed to 32
// or 25. The rule: the total equals the sum of the visible parts exactly, on every row. On a floored row the points
// the display floor added are a part of their own, labelled Floor, after Skills, Experience, Seniority and Industry,
// on the desktop bars and on the phone tiles. On a row where the floor added nothing, no Floor part appears at all.
// Display only: the number and the four shares are the server's, unchanged.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import type { CandidateProfile } from "@/lib/resume/types";
import { floorPartValue } from "@/lib/jobs/floorPart";

// A real path as the fallback, not "#": jsx-a11y/anchor-is-valid rejects a bare fragment, and a fixture that can be
// valid should be. The mock only needs to render an anchor with the label the cell reads.
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "/jobs"} {...p}>{children}</a> }));
vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));

import JobDetailView from "@/components/jobs/JobDetailView";

type Shares = { skills: number; experience: number; seniority: number; industry: number };
const job = (score: number, shares: Shares, floorApplied: boolean): LiveJob => ({
  id: "fx-floor-1", title: "Senior QA Engineer", company: "Fixture Co", location: "Remote", date: "", postedAt: "",
  salary: "", category: "engineering", remote: true, country: "US", type: "Full-time", directSource: true,
  applyUrl: "https://boards.greenhouse.io/fixture/jobs/1", skills: ["Playwright"], description: "Test automation.",
  matchScore: score,
  matchBreakdown: { ...shares, recency: 0, shares, ...(floorApplied ? { floorApplied: true } : {}) },
} as LiveJob);

const candidate: CandidateProfile = {
  name: "A", email: "", phone: "", headline: "QA Engineer", summary: "", skills: ["Playwright"],
  experience: [{ id: "e1", company: "X", role: "QA Engineer", startDate: "2019-01", endDate: "2025-01", bullets: [] }],
  education: [], certifications: [], confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
};
const noop = () => {};
const show = (j: LiveJob) => render(
  <JobDetailView job={j} candidate={candidate} user={{ id: "u" } as any} isPro isSaved={false} onSave={noop} onApply={noop} onBack={noop} />
);
const desktopBars = () => within(screen.getByTestId("desktop-pref-subscores")).getAllByRole("progressbar")
  .map((b) => Number(b.getAttribute("aria-valuenow")));
const phoneTiles = () => (Array.from(screen.getByTestId("mobile-pref-score").querySelectorAll('[data-testid="match-tile"]')) as HTMLElement[])
  .map((t) => ({ label: t.querySelector("dt")?.textContent, value: Number((t.querySelector("dd")?.textContent || "").replace(/[^0-9]/g, "")) }));
const sum = (xs: number[]) => xs.reduce((n, v) => n + v, 0);
afterEach(cleanup);

describe("floorPartValue: the points the floor added, or nothing", () => {
  it.each([
    ["live row, parts 32", 35, { skills: 10, experience: 8, seniority: 14, industry: 0 }, true, 3],
    ["live row, parts 25", 35, { skills: 0, experience: 7, seniority: 18, industry: 0 }, true, 10],
    ["unfloored row", 61, { skills: 22, experience: 9, seniority: 18, industry: 12 }, false, null],
    ["floored flag but parts already make the number", 35, { skills: 20, experience: 15, seniority: 0, industry: 0 }, true, null],
  ] as const)("%s", (_n, score, shares, floored, want) => {
    expect(floorPartValue(score, { shares, ...(floored ? { floorApplied: true } : {}) })).toBe(want);
  });
  it("no shares, no score: nothing", () => {
    expect(floorPartValue(35, { floorApplied: true })).toBeNull();
    expect(floorPartValue(null, { floorApplied: true, shares: { skills: 0, experience: 0, seniority: 0, industry: 0 } })).toBeNull();
  });
});

describe("the detail draws the floor as a part, and the visible parts sum to the printed total", () => {
  it("floored, parts 25: desktop bars 0 + 7 + 18 + 0 + Floor 10 = 35, phone tiles the same, five of them", () => {
    show(job(35, { skills: 0, experience: 7, seniority: 18, industry: 0 }, true));
    expect(desktopBars()).toEqual([0, 7, 18, 0, 10]);
    expect(sum(desktopBars())).toBe(35);
    expect(within(screen.getByTestId("desktop-pref-subscores")).getByText("Floor")).toBeTruthy();
    expect(phoneTiles().map((t) => t.label)).toEqual(["Skills", "Experience", "Seniority", "Industry", "Floor"]);
    expect(sum(phoneTiles().map((t) => t.value))).toBe(35);
  });

  it("floored, parts 32: Floor 3", () => {
    show(job(35, { skills: 10, experience: 8, seniority: 14, industry: 0 }, true));
    expect(desktopBars().at(-1)).toBe(3);
    expect(sum(desktopBars())).toBe(35);
    expect(sum(phoneTiles().map((t) => t.value))).toBe(35);
  });

  it("unfloored (19b7cc4d's detail, 22/9/18/12 = 61): four parts, no Floor anywhere, sum 61", () => {
    show(job(61, { skills: 22, experience: 9, seniority: 18, industry: 12 }, false));
    expect(desktopBars()).toEqual([22, 9, 18, 12]);
    expect(phoneTiles().map((t) => t.label)).toEqual(["Skills", "Experience", "Seniority", "Industry"]);
    expect(screen.queryByText("Floor")).toBeNull();
    expect(sum(desktopBars())).toBe(61);
  });

  it("the number printed is the server's: the floor part changes what is shown, not the score", () => {
    show(job(35, { skills: 0, experience: 7, seniority: 18, industry: 0 }, true));
    expect(Number((screen.getByTestId("match-tile-overall").textContent || "").replace(/[^0-9]/g, ""))).toBe(35);
  });
});
