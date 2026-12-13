// @vitest-environment jsdom
// Owner 10 Dec: the number at the top of the Match Score panel and the bars beside it must come from ONE scorer.
// The total is the server preference score when the row carries one; the bars must then be that score's own parts.
// The resume fit sub-scores (skill/50, title/25, experience/15) belong on screen only when the total itself came
// from them. These cases pin the arithmetic, not the wording, so a future relabel cannot hide a wrong source.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import type { CandidateProfile } from "@/lib/resume/types";

vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "#"} {...p}>{children}</a> }));
vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));

import JobDetailView from "@/components/jobs/JobDetailView";
import { computeFitDiagnostics, toFitInput, remapMatchScore, clampMatchScore } from "@/lib/matcher/scoring";

const base = (over: Record<string, unknown> = {}): LiveJob => ({
  id: "fx-score-1", title: "Senior Data Analyst", company: "Fixture Analytics", location: "Remote UK", date: "", postedAt: "",
  salary: "", category: "data", remote: true, country: "GB", type: "Full-time", directSource: true,
  applyUrl: "https://boards.greenhouse.io/fixture/jobs/1", skills: ["SQL", "Python"],
  description: "We need a senior data analyst with SQL and Python to build dashboards.", ...over,
} as LiveJob);

const candidate: CandidateProfile = {
  name: "A", email: "", phone: "", headline: "Data Analyst", summary: "", skills: ["SQL", "Python"],
  experience: [{ id: "e1", company: "X", role: "Data Analyst", startDate: "2019-01", endDate: "2025-01", bullets: [] }],
  education: [], certifications: [], confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
};

const noop = () => {};
const show = (job: LiveJob, isPro = true) => render(
  <JobDetailView job={job} candidate={candidate} user={{ id: "u" } as any} isPro={isPro} isSaved={false}
    onSave={noop} onApply={noop} onBack={noop} />
);
const tileValues = () => screen.getAllByTestId(/match-tile/).map((t) => {
  const dd = t.querySelector("dd");
  return Number((dd?.textContent || "").replace(/[^0-9]/g, ""));
});
afterEach(cleanup);

describe("match score panel: one scorer for the total and its bars", () => {
  it("server score on the row: the bars are that score's own parts, not the resume fit sub-scores", () => {
    const breakdown = { role: 0, location: 100, level: 100, jobType: 100, recency: 100 };
    show(base({ matchScore: 92, matchBreakdown: breakdown }));

    // The preference parts replace the resume fit tiles: one scorer on screen.
    expect(screen.getByTestId("mobile-pref-score")).toBeTruthy();
    expect(screen.queryByTestId("mobile-match-score")).toBeNull();

    // Owner, 13 Dec, verbatim: "sabka 6 ka 6 mat dikhaoo. only 3 dikhao overall jitna ata he and baki 3 jisme jyada
    // hoane". The total first, then the THREE parts that contributed most - location, level and job type at 100 each.
    // Role is 0 on this row, so it is not one of the three: a zero part explains nothing and must never take a slot.
    expect(tileValues()).toEqual([92, 100, 100, 100]);

    // The desktop bar row names the same three parts, by contribution.
    const bars = within(screen.getByTestId("desktop-pref-subscores"));
    expect(bars.getAllByRole("progressbar").map((b) => Number(b.getAttribute("aria-valuenow"))))
      .toEqual([100, 100, 100]);
    expect(bars.queryByText("Role")).toBeNull();
  });

  it("no server score on the row: the total is the fit score the bars decompose", () => {
    const job = base();
    show(job);
    const fit = computeFitDiagnostics(candidate, toFitInput(job));
    const pct = (points: number, max: number) => Math.min(100, Math.max(0, Math.round((points / max) * 100)));
    const overall = clampMatchScore(remapMatchScore(fit.score));

    expect(screen.getByTestId("mobile-match-score")).toBeTruthy();
    expect(screen.queryByTestId("mobile-pref-score")).toBeNull();
    // Same diagnostics feed the total and the three bars: skill/50, title/25, experience/15.
    expect(tileValues()).toEqual([
      overall,
      pct(fit.breakdown.experienceScore, 15),
      pct(fit.breakdown.skillScore, 50),
      pct(fit.breakdown.titleScore, 25),
    ]);
  });

  it("server score with no breakdown yet keeps its number and its fit bars", () => {
    // matchBreakdown lands only with the unlocked row (service.ts:1615), so this state is real while the
    // unlock is in flight. The panel must not go blank: the number stays and the fit bars still draw.
    const job = base({ matchScore: 92 });
    show(job);
    const fit = computeFitDiagnostics(candidate, toFitInput(job));
    const pct = (points: number, max: number) => Math.min(100, Math.max(0, Math.round((points / max) * 100)));

    expect(screen.queryByTestId("mobile-pref-score")).toBeNull();
    expect(screen.getByTestId("mobile-match-score")).toBeTruthy();
    expect(tileValues()).toEqual([
      92,
      pct(fit.breakdown.experienceScore, 15),
      pct(fit.breakdown.skillScore, 50),
      pct(fit.breakdown.titleScore, 25),
    ]);
  });

  it("locked viewer with a server score keeps the masked tiles", () => {
    show(base({ matchScore: 92, scoreRevision: "rev1.f.1", matchBreakdown: { role: 0, location: 100, level: 100, jobType: 100, recency: 100 } }), false);
    expect(screen.queryByTestId("mobile-pref-score")).toBeNull();
    const tiles = screen.getAllByTestId(/match-tile/);
    expect(tiles).toHaveLength(4);
    expect(tiles[1].textContent).toContain("••%");
  });
});
