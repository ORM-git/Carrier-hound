// @vitest-environment jsdom
// Row 12 display consistency: within one response, the card, the detail header (desktop), the honest four-tile mobile
// Match Score (#753) and Match Insights all show the score from ONE source (the job's shared score, else ONE fit
// diagnostics computation). No tile recomputes on its own. Fixtures only; components are rendered, not changed.
import React from "react";
import { readFileSync } from "fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import type { CandidateProfile } from "@/lib/resume/types";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));
vi.mock("@/lib/matcher/scoring", async () => {
  const actual = await vi.importActual<typeof import("@/lib/matcher/scoring")>("@/lib/matcher/scoring");
  return { ...actual, computeFitDiagnostics: vi.fn(actual.computeFitDiagnostics) };
});
// Match Insights stand-in: records the props it is handed and shows the number the real panel computes from them
// (`displayMatchScore(job, diagnostics)`, source-asserted in matchScoreContract.test.ts).
const panelProps: any[] = [];
vi.mock("@/components/jobs/JobAiToolsPanel", async () => {
  const { displayMatchScore } = await vi.importActual<typeof import("@/lib/matcher/scoring")>("@/lib/matcher/scoring");
  return {
    default: (p: any) => {
      panelProps.push(p);
      const canSee = p.isPro && !p.job.proUnlockError;
      const s = displayMatchScore(canSee ? p.job : { ...p.job, matchScore: null }, canSee ? p.diagnostics : null);
      return <div data-testid="insights-score">{s === null ? "none" : String(s)}</div>;
    },
  };
});

import JobDetailView from "@/components/jobs/JobDetailView";
import { computeFitDiagnostics, displayMatchScore, toFitInput } from "@/lib/matcher/scoring";

const baseJob: LiveJob = {
  id: "job-ds-1", title: "Senior Data Analyst", company: "Fixture Analytics", location: "Remote UK", date: "", postedAt: "",
  salary: "", category: "data", remote: true, country: "GB", type: "Full-time", directSource: true,
  applyUrl: "https://boards.greenhouse.io/fixture/jobs/1", skills: ["SQL", "Python", "Tableau"],
  description: "We need a senior data analyst with SQL, Python and Tableau to build dashboards and analysis.",
};
const cand: CandidateProfile = {
  name: "A", email: "", phone: "", headline: "Data Analyst", summary: "", skills: ["SQL", "Python"],
  experience: [{ id: "e1", company: "X", role: "Data Analyst", startDate: "2019-01", endDate: "2025-01", bullets: [] }],
  education: [], certifications: [], confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
};

// The card's rule from src/app/jobs/page.tsx getJobMatchScore (bound to the source by the last test below).
const cardScore = (job: LiveJob, isPro: boolean) =>
  isPro ? displayMatchScore(job, computeFitDiagnostics(cand, toFitInput(job)))
    : typeof job.matchScore === "number" && typeof job.scoreRevision === "string" && job.scoreRevision.includes(".f.") ? displayMatchScore(job, null) : null;

const view = (job: LiveJob, isPro = true) => (
  <JobDetailView job={job} candidate={cand} user={null} isPro={isPro} isSaved={false} onSave={() => {}} onApply={() => {}} onBack={() => {}} />
);
const num = (s: string | null | undefined) => (s ?? "").replace(/[^0-9•—]/g, "");
function readTiles() {
  const mobile = screen.getByTestId("mobile-match-score");
  const desktop = screen.getByTestId("desktop-match-score");
  const desktopRow = (label: string) => num(within(desktop).getByText(label).nextElementSibling?.textContent);
  return {
    mobileOverall: num(within(mobile).getByTestId("match-tile-overall").querySelector("dd")?.textContent),
    desktopOverall: num(desktop.querySelector(".text-\\[34px\\]")?.textContent),
    insights: screen.getByTestId("insights-score").textContent,
    mobileSubs: within(mobile).getAllByTestId("match-tile").map((t) => num(t.querySelector("dd")?.textContent)),
    desktopSubs: ["Experience Level", "Skill", "Role Match"].map(desktopRow),
  };
}

afterEach(() => { cleanup(); panelProps.length = 0; vi.mocked(computeFitDiagnostics).mockClear(); });

describe("row 12: one source of truth per response across card, detail and diagnostics tiles", () => {
  it("Pro, no server score: every overall equals the card, and all tiles read ONE diagnostics computation", () => {
    render(view(baseJob));
    const calls = vi.mocked(computeFitDiagnostics).mock.results;
    expect(calls.length).toBe(1); // the detail computes diagnostics once; no tile recomputes
    const diagnostics = calls[0].value;
    expect(panelProps.at(-1).diagnostics).toBe(diagnostics); // Match Insights gets the same object, not a copy
    const t = readTiles();
    const card = String(cardScore(baseJob, true));
    expect([t.mobileOverall, t.desktopOverall, t.insights]).toEqual([card, card, card]);
    expect(t.mobileSubs).toEqual(t.desktopSubs);
    const pct = (p: number, max: number) => String(Math.min(100, Math.max(0, Math.round((p / max) * 100))));
    expect(t.mobileSubs).toEqual([pct(diagnostics.breakdown.experienceScore, 15), pct(diagnostics.breakdown.skillScore, 50), pct(diagnostics.breakdown.titleScore, 25)]);
  });

  it("Pro with a server score: the shared score wins on every surface; breakdown tiles still come from the one diagnostics", () => {
    const job = { ...baseJob, matchScore: 64, scoreRevision: "1.p.fixture" };
    render(view(job));
    expect(vi.mocked(computeFitDiagnostics).mock.calls.length).toBe(1); // before cardScore, which calls it too
    const t = readTiles();
    expect([t.mobileOverall, t.desktopOverall, t.insights, String(cardScore(job, true))]).toEqual(["64", "64", "64", "64"]);
    expect(t.mobileSubs).toEqual(t.desktopSubs);
  });

  it("re-rendering the same response never recomputes; a new job object moves every tile together", () => {
    const { rerender } = render(view(baseJob));
    rerender(view(baseJob));
    expect(vi.mocked(computeFitDiagnostics).mock.calls.length).toBe(1);
    const before = readTiles();
    const changed: LiveJob = { ...baseJob, skills: ["Rust", "Go"], description: "Rust Go systems engineering", title: "Data Analyst" };
    rerender(view(changed));
    expect(vi.mocked(computeFitDiagnostics).mock.calls.length).toBe(2);
    const after = readTiles();
    const card = String(cardScore(changed, true));
    expect([after.mobileOverall, after.desktopOverall, after.insights]).toEqual([card, card, card]);
    expect(after.mobileSubs).toEqual(after.desktopSubs);
    expect(after).not.toEqual(before); // negative control: a changed input really changes what is shown
  });

  it("Free with a server .f. score: card, mobile and desktop overall agree; breakdown masked; Insights gets no diagnostics", () => {
    const job = { ...baseJob, matchScore: 58, scoreRevision: "1.f.fixture" };
    render(view(job, false));
    const t = readTiles();
    expect([t.mobileOverall, t.desktopOverall, String(cardScore(job, false))]).toEqual(["58", "58", "58"]);
    expect(t.mobileSubs).toEqual(["••", "••", "••"]);
    expect(t.desktopSubs).toEqual(["••", "••", "••"]);
    expect(panelProps.at(-1).diagnostics).toBeNull();
    expect(t.insights).toBe("none");
  });

  it("negative control: a stale Pro (.p.) score never reaches a Free card or tile", () => {
    const job = { ...baseJob, matchScore: 91, scoreRevision: "1.p.fixture" };
    render(view(job, false));
    expect(cardScore(job, false)).toBeNull();
    expect(screen.queryByTestId("desktop-match-score")).toBeNull();
    expect(document.body.textContent).not.toContain("91");
  });

  it("the card rule above is the one src/app/jobs/page.tsx uses", () => {
    const page = readFileSync("src/app/jobs/page.tsx", "utf8");
    expect(page).toContain('job.scoreRevision.includes(".f.")');
    expect(page).toContain("return displayMatchScore(job, computeFitDiagnostics(candidate, toFitInput(job)));");
  });
});
