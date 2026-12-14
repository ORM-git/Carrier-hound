// @vitest-environment jsdom
// Jobs Overview Match Score: four tiles (overall + Experience Level, Skill, Role Match) with a confirmed resume and
// usable diagnostics; owner 9 Dec: a resume-less viewer with a server score sees the overall % plus the preference
// breakdown (Role / Location / Level / Job type / Recency) with the upload prompt as a secondary nudge; honest states
// when there is no server score; Free keeps the three resume sub-scores masked; no invented "Industry" dimension -
// and since 13 Dec the third named part is Company type, from real company-category data, unknown when a row has none.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { keepSameJobLogoIdentity, type LiveJob } from "@/lib/jobs/service";
import { detailJobForEntitlement } from "@/lib/matcher/scoreCache";
import type { CandidateProfile } from "@/lib/resume/types";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));
vi.mock("@/lib/matcher/scoring", async () => {
  const actual = await vi.importActual<typeof import("@/lib/matcher/scoring")>("@/lib/matcher/scoring");
  return { ...actual, computeFitDiagnostics: vi.fn(actual.computeFitDiagnostics) };
});

import JobDetailView, { type ResumeState } from "@/components/jobs/JobDetailView";
import { computeFitDiagnostics, displayMatchScore, toFitInput } from "@/lib/matcher/scoring";
import { MATCH_TIER_SENTENCE_LABEL, matchTier } from "@/lib/jobs/matchLabel";

const job: LiveJob = {
  id: "job-ms-1", title: "Senior Data Analyst", company: "Fixture Analytics", location: "Remote UK", date: "", postedAt: "",
  salary: "", category: "data", remote: true, country: "GB", type: "Full-time", directSource: true,
  applyUrl: "https://boards.greenhouse.io/fixture/jobs/1", skills: ["SQL", "Python", "Tableau"],
  description: "We need a senior data analyst with SQL, Python and Tableau to build dashboards and analysis.",
};
const candidate = (over: Partial<CandidateProfile> = {}): CandidateProfile => ({
  name: "A", email: "", phone: "", headline: "Data Analyst", summary: "", skills: ["SQL", "Python"],
  experience: [{ id: "e1", company: "X", role: "Data Analyst", startDate: "2019-01", endDate: "2025-01", bullets: [] }],
  education: [], certifications: [], confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", ...over,
});

function show(props: { job?: LiveJob; candidate?: CandidateProfile | null; isPro?: boolean; resumeState?: ResumeState; preferredCompanyTypes?: string[]; preferredIndustries?: string[] }) {
  return render(
    <JobDetailView job={props.job ?? job} candidate={props.candidate === undefined ? candidate() : props.candidate} user={null}
      isPro={props.isPro ?? true} isSaved={false} onSave={() => {}} onApply={() => {}} onBack={() => {}}
      {...(props.resumeState ? { resumeState: props.resumeState } : {})}
      {...(props.preferredCompanyTypes ? { preferredCompanyTypes: props.preferredCompanyTypes } : {})}
      {...(props.preferredIndustries ? { preferredIndustries: props.preferredIndustries } : {})} />,
  );
}
const tileTexts = (section: HTMLElement) =>
  [within(section).getByTestId("match-tile-overall"), ...within(section).getAllByTestId("match-tile")].map(
    (t) => `${t.querySelector("dd")?.textContent?.trim()} ${t.querySelector("dt")?.textContent?.trim()}`,
  );
const pct = (points: number, max: number) => Math.min(100, Math.max(0, Math.round((points / max) * 100)));

afterEach(() => { cleanup(); vi.mocked(computeFitDiagnostics).mockClear(); });

describe("Match Score with a confirmed resume and real diagnostics", () => {
  it("shows four tiles: overall (= displayMatchScore) with its label, then Experience Level, Skill and Role Match", () => {
    const d = computeFitDiagnostics(candidate(), toFitInput(job));
    const overall = displayMatchScore(job, d)!;
    show({});
    const section = screen.getByTestId("mobile-match-score");
    expect(within(section).getByRole("heading", { name: "Match Score" })).toBeTruthy();
    // Owner report 9 Dec: the expected label comes from the shared table, never a local copy of the ladder.
    const tier = matchTier(overall)!;
    const label = MATCH_TIER_SENTENCE_LABEL[tier];
    expect(tileTexts(section)).toEqual([
      `${overall}% ${label}`,
      `${pct(d.breakdown.experienceScore, 15)}% Experience Level`,
      `${pct(d.breakdown.skillScore, 50)}% Skill`,
      `${pct(d.breakdown.titleScore, 25)}% Role Match`,
    ]);
    // 14 Dec: the mobile tile row is unchanged (four tiles). The industry part lives on the desktop panel only, and
    // this fixture has no company industry, so nothing here claims a sector.
    expect(tileTexts(section)).toHaveLength(4);
  });

  it("overall uses the server display score when the job carries one (same rule as cards)", () => {
    show({ job: { ...job, matchScore: 64 } });
    expect(within(screen.getByTestId("mobile-match-score")).getByTestId("match-tile-overall").textContent).toContain("64");
    expect(screen.getByTestId("desktop-match-score").textContent).toContain("64%");
  });

  it("a genuine 0 skill score renders 0%, not unavailable", () => {
    const c = candidate({ skills: ["Pottery"], headline: "Potter", experience: [] });
    const d = computeFitDiagnostics(c, toFitInput(job));
    expect(d.breakdown.skillScore).toBe(0); // precondition from the real scorer
    show({ candidate: c });
    const skill = within(screen.getByTestId("mobile-match-score")).getAllByTestId("match-tile")[1];
    expect(skill.textContent?.replace(/\s+/g, "")).toBe("0%Skill");
  });

  it("desktop: each sub-score renders a bar whose value matches the number (Pro)", () => {
    const d = computeFitDiagnostics(candidate(), toFitInput(job));
    show({});
    const desktop = screen.getByTestId("desktop-match-score");
    const bars = within(desktop).getAllByRole("progressbar");
    // Five parts since 14 Dec: the third named part is still Company type, and the fifth is Industry match, which
    // reads companies.industry (the 24-sector axis). Two different numbers under two different names - the point of
    // the original header was never "no industry part", it was "never a new label over the same number". This job
    // carries neither a company category nor an industry, so both parts are unknown ("Unknown"), never a made-up 0%.
    expect(bars.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Experience Level sub-score",
      "Skill sub-score",
      "Company type sub-score",
      "Role Match sub-score",
      "Industry match sub-score",
    ]);
    const expected = [
      pct(d.breakdown.experienceScore, 15),
      pct(d.breakdown.skillScore, 50),
      0,
      pct(d.breakdown.titleScore, 25),
      // Industry match: the fixture carries no company industry, so the part is unknown - the attribute is absent
      // (null), which Number() reads as 0 only because the test asks for it to.
      null,
    ];
    bars.forEach((bar, i) => {
      if (expected[i] === null) {
        expect(bar.getAttribute("aria-valuenow")).toBeNull();
      } else {
        expect(Number(bar.getAttribute("aria-valuenow"))).toBe(expected[i]);
        const fill = bar.firstElementChild as HTMLElement;
        expect(fill.style.width).toBe(`${expected[i]}%`);
      }
    });
  });

  it("desktop: Free without a resume sees the overall % and the preference breakdown, values match the bar widths", () => {
    show({
      isPro: false, candidate: null,
      job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { role: 80, location: 67, level: 50, jobType: 100, recency: 40 } },
    });
    const desktop = screen.getByTestId("desktop-match-score");
    expect(desktop.textContent).toContain("62%");
    const pref = screen.getByTestId("desktop-pref-subscores");
    const bars = within(pref).getAllByRole("progressbar");
    // Owner, 13 Dec, verbatim: "sabka 6 ka 6 mat dikhaoo. only 3 dikhao overall jitna ata he and baki 3 jisme jyada
    // hoane" - the three parts that contributed most to this row's 62: job type 100, role 80, location 67. Level (50)
    // and recency (40) are the rest and are not named.
    expect(bars.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Job type sub-score", "Role sub-score", "Location sub-score",
    ]);
    const expected = [100, 80, 67];
    bars.forEach((bar, i) => {
      expect(Number(bar.getAttribute("aria-valuenow"))).toBe(expected[i]);
      expect((bar.firstElementChild as HTMLElement).style.width).toBe(`${expected[i]}%`);
    });
    expect(pref.textContent).not.toContain("Experience Level");
    expect(pref.textContent).not.toContain("Skill");
    expect(screen.getByTestId("desktop-match-resume-nudge")).toBeTruthy();
  });

  it("desktop breakdown labels the industry part for what it measures", () => {
    show({});
    const desktop = screen.getByTestId("desktop-match-score");
    expect(desktop.textContent).toContain("Role Match");
    // 14 Dec: a real sector axis exists now, so the panel names it. The label says "match", not "experience":
    // the input is the industries the reader selected, not their employment history.
    expect(desktop.textContent).toContain("Industry match");
    expect(desktop.textContent).not.toMatch(/industry experience/i);
  });
});

describe("honest states: never a percentage", () => {
  const noNumbers = () => {
    expect(screen.queryByTestId("mobile-match-score")).toBeNull();
    expect(screen.queryByTestId("desktop-match-score")).toBeNull();
    expect(screen.queryAllByTestId("match-tile")).toHaveLength(0);
  };

  it("a total its own parts do not explain keeps the number and says what it is based on", () => {
    // Owner, 13 Dec: the ring stays, the five empty bars go. A reader sees the number and one line naming the basis
    // instead of five zeros that read as an invented score.
    show({ job: { ...job, matchScore: 95, scoreRevision: "v.p.abc", matchBreakdown: { role: 0, location: 0, level: 0, jobType: 0, recency: 0, resume: null, preferredSkills: null } } });
    expect(screen.getByTestId("desktop-match-score").textContent).toContain("95");
    expect(screen.queryByTestId("desktop-pref-subscores")).toBeNull();
    expect(screen.getByTestId("desktop-score-basis").textContent).toContain("resume and skills");
    // Same row, same words: the phone prints the same basis sentence, not a different story from the fit sub-scores.
    expect(screen.getByTestId("mobile-score-basis").textContent).toContain("resume and skills");
    expect(screen.getByTestId("desktop-score-basis").textContent).toBe(screen.getByTestId("mobile-score-basis").querySelector("p")!.textContent);
  });

  it("a resume read that never resolves settles on the unavailable sentence instead of checking forever", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      show({ job: { ...job, matchScore: null }, candidate: null, resumeState: "loading" as ResumeState });
      expect(screen.getByTestId("desktop-match-state").textContent).toContain("Checking your resume");
      act(() => { vi.advanceTimersByTime(3000); });
      expect(screen.getByTestId("desktop-match-state").getAttribute("data-state")).toBe("unavailable");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the tiles account for the whole ring: a measured resume part gets its own tile", () => {
    // Owner report, 13 Dec: ring 95 over five tiles that summed to 80.45. The resume boost (0-15) and preferred skills
    // (0-6) are part of the same total, so when they were measured they get a tile of their own and the parts add up.
    // Owner, 13 Dec: three named parts, so the measured resume part has to be one of the three HIGHEST to appear. Here
    // it is the highest: resume 100 over role 40, location 30, job type 10, recency 5.
    show({ job: { ...job, matchScore: 95, scoreRevision: "v.p.abc", matchBreakdown: { role: 40, location: 30, level: 0, jobType: 10, recency: 5, resume: 100, preferredSkills: null } } });
    const bars = screen.getByTestId("desktop-pref-subscores");
    const resumeRow = within(bars).getByText("Resume").closest("div")!.parentElement!;
    expect(within(resumeRow).getByText("100%")).toBeTruthy();
    // The rest of the parts are not named, and a part nobody measured is never named as a zero.
    expect(within(bars).queryByText("Preferred skills")).toBeNull();
    expect(within(bars).queryByText("Level")).toBeNull();
    expect(within(bars).queryByText("Recency")).toBeNull();
  });

  it("a level the reader never set is never one of the three named parts", () => {
    // Owner, 13 Dec: three parts by contribution. A null level contributed nothing, so it cannot take one of the three
    // slots - and it must not be dressed up as a "Not set" zero under a real total either.
    show({ job: { ...job, matchScore: 74, scoreRevision: "v.p.abc", matchBreakdown: { role: 100, location: 100, level: null, jobType: 100, recency: 9, resume: null, preferredSkills: null } } });
    const bars = screen.getByTestId("desktop-pref-subscores");
    expect(within(bars).getAllByRole("progressbar")).toHaveLength(3);
    expect(within(bars).queryByText("Level")).toBeNull();
    expect(within(bars).queryByText("Not set")).toBeNull();
  });

  it("shows no number or bars for Wise when widened or zero-raw, but shows the strict job's number", () => {
    const wise = { ...job, id: "68b1ebff-d2bd-46af-9ef7-f923356e35ad", title: "FP&A Analyst (Finance Business Partnering)" };
    const listing = { ...wise, matchScore: null, tierProvenance: { tier: 1, relaxations: ["category"] } };
    const fresh = { ...wise, matchScore: 65, scoreRevision: "p.1" };
    const merged = keepSameJobLogoIdentity(fresh, listing);
    expect(merged.tierProvenance).toEqual(listing.tierProvenance);
    const oldScore = vi.fn(() => 78);
    const widened = detailJobForEntitlement(merged, [listing], true, "snapshot", oldScore)!;
    const widenedView = show({ job: widened });
    expect(screen.getByTestId("detail-broader-match").textContent).toBe("Broader match");
    // Owner, 13 Dec, supersedes the earlier rule: a broader row prints its score like any other ("Broader me bhi lagao
    // score"). What it must NOT do is print the server's preference tiles under a number the server never produced - a
    // row with no server score draws the browser fit and that fit's own sub-scores, or nothing at all.
    expect(screen.queryByTestId("desktop-pref-subscores")).toBeNull();
    widenedView.unmount();

    const zeroRaw = detailJobForEntitlement({ ...wise, matchScoreSuppressed: true, matchScore: null }, [], true, "snapshot", oldScore)!;
    const zeroView = show({ job: zeroRaw });
    expect(oldScore).not.toHaveBeenCalled();
    expect(screen.queryByTestId("detail-broader-match")).toBeNull();
    noNumbers();
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);
    zeroView.unmount();

    show({ job: { ...job, matchScore: 74 } });
    expect(screen.getByTestId("desktop-match-score").textContent).toContain("74%");
  });

  it("no resume: the prompt says what the score is, on phone and desktop", () => {
    show({ candidate: null, resumeState: "none" });
    noNumbers();
    expect(screen.getByTestId("mobile-match-resume-prompt").textContent).toContain("Scored on your preferences");
    // The desktop state is the locked panel, whose approved title names the same fact.
    expect(screen.getByTestId("desktop-match-resume-prompt").textContent).toContain("Your score is built from your preferences");
  });

  it("unconfirmed resume: asks to confirm, does not score", () => {
    show({ candidate: null, resumeState: "unconfirmed" });
    noNumbers();
    expect(screen.getByTestId("mobile-match-resume-prompt").textContent).toContain("Confirm your resume");
    expect(computeFitDiagnostics).not.toHaveBeenCalled();
  });

  it("unconfirmed candidate passed without a state prop is still not scored", () => {
    show({ candidate: candidate({ confirmedAt: undefined }) });
    noNumbers();
    expect(screen.getByTestId("mobile-match-resume-prompt").getAttribute("data-state")).toBe("unconfirmed");
  });

  it("resume still loading: busy status, no prompt to upload", () => {
    show({ candidate: null, resumeState: "loading" });
    noNumbers();
    const status = screen.getByTestId("mobile-match-resume-prompt");
    expect(status.getAttribute("aria-busy")).toBe("true");
    expect(status.textContent).not.toMatch(/upload/i);
  });

  it("missing diagnostics: unavailable, even if the job carries a server score", () => {
    vi.mocked(computeFitDiagnostics).mockImplementationOnce(() => { throw new Error("FIXTURE: diagnostics failed"); });
    show({ job: { ...job, matchScore: 71 } });
    noNumbers();
    expect(screen.getByTestId("mobile-match-resume-prompt").getAttribute("data-state")).toBe("unavailable");
    expect(screen.getByTestId("desktop-match-state").getAttribute("data-state")).toBe("unavailable");
    expect(document.body.textContent).not.toContain("71%");
  });
});

describe("masking", () => {
  it("Free with a confirmed resume but no server Free score: tiles are masked, no real percentage or match label", () => {
    show({ isPro: false });
    const section = screen.queryByTestId("mobile-match-score");
    // No Free-tier server number: the breakdown never renders real digits.
    if (section) expect(section.textContent).not.toMatch(/\d/);
  });

  it("Free without a resume and a server Free-tier score (.f.): overall + preference parts show, no resume sub-scores", () => {
    show({
      isPro: false, candidate: null,
      job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { role: 80, location: 67, level: 50, jobType: 100, recency: 40 } },
    });
    const section = screen.getByTestId("mobile-pref-score");
    expect(screen.queryByTestId("mobile-match-score")).toBeNull();
    expect(tileTexts(section)).toEqual(["62% Good match", "100% Job type", "80% Role", "67% Location"]);
    expect(screen.getByTestId("mobile-match-resume-nudge")).toBeTruthy();
  });

  it("Free with a confirmed resume and a server Free-tier score: the three resume sub-scores stay masked even when a breakdown is sent", () => {
    show({
      isPro: false,
      job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { role: 80, location: 67, level: 50, jobType: 100, recency: 40 } },
    });
    const section = screen.getByTestId("mobile-match-score");
    expect(tileTexts(section)).toEqual(["62% Good match", "••% Experience Level", "••% Skill", "••% Role Match"]);
    expect(screen.queryByTestId("desktop-pref-subscores")).toBeNull();
    expect(screen.queryByTestId("mobile-match-resume-nudge")).toBeNull();
  });

  it("Free without a resume and no preference breakdown (no saved answers): the masked four-tile row and the nudge, nothing invented", () => {
    show({ isPro: false, candidate: null, job: { ...job, matchScore: 62, scoreRevision: "v.f.abc" } });
    const section = screen.getByTestId("mobile-match-score");
    expect(tileTexts(section)).toEqual(["62% Good match", "••% Experience Level", "••% Skill", "••% Role Match"]);
    expect(screen.queryByTestId("desktop-pref-subscores")).toBeNull();
    expect(screen.getByTestId("mobile-match-resume-nudge")).toBeTruthy();
  });

  it("a resume that ranks from the onboarding upload (confirmed state, no candidate row) is not asked for again", () => {
    show({
      isPro: false, candidate: null, resumeState: "confirmed",
      job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { role: 80, location: 67, level: 50, jobType: 100, recency: 40 } },
    });
    // The feed is scoring this viewer with the resume they uploaded at onboarding; the detail used to say "Add a
    // resume to sharpen it" because it only ever read candidate_profiles.
    expect(screen.queryByTestId("mobile-match-resume-nudge")).toBeNull();
    expect(screen.queryByTestId("desktop-match-resume-nudge")).toBeNull();
    // The browser breakdown still needs the rich confirmed fields, which this door does not produce.
    const section = screen.getByTestId("mobile-pref-score");
    expect(tileTexts(section)).toEqual(["62% Good match", "100% Job type", "80% Role", "67% Location"]);
  });

  it("a resume on record that could not be used keeps the nudge, worded as confirm rather than add", () => {
    show({ isPro: false, candidate: null, resumeState: "unconfirmed", job: { ...job, matchScore: 62, scoreRevision: "v.f.abc" } });
    const nudge = screen.getByTestId("mobile-match-resume-nudge");
    expect(nudge.getAttribute("data-state")).toBe("unconfirmed");
    expect(nudge.textContent).toMatch(/Confirm your resume/);
  });

  it("Free never shows a stale Pro-tier (.p.) score or a browser fit fallback", () => {
    show({ isPro: false, job: { ...job, matchScore: 91, scoreRevision: "v.p.abc" } });
    expect(document.body.textContent).not.toContain("91%");
    const section = screen.queryByTestId("mobile-match-score");
    if (section) expect(section.textContent).not.toMatch(/\d/);
  });

  it("desktop: Free without a resume and a server Free-tier score (.f.) shows the overall number and label plus the preference breakdown", () => {
    show({
      isPro: false, candidate: null,
      job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { role: 80, location: 67, level: 50, jobType: 100, recency: 40 } },
    });
    const desktop = screen.getByTestId("desktop-match-score");
    expect(desktop.textContent).toContain("62%");
    expect(desktop.textContent).toContain("Good match");
    // Owner, 13 Dec: the three parts that contributed most - job type, role, location - not all five.
    for (const label of ["Job type", "Role", "Location"]) {
      expect(desktop.textContent).toContain(label);
    }
    for (const label of ["Level", "Recency"]) {
      expect(desktop.textContent).not.toContain(label);
    }
    for (const label of ["Experience Level", "Skill", "Role Match"]) {
      expect(desktop.textContent).not.toContain(label);
    }
  });

  it("desktop: Free never shows a stale Pro-tier (.p.) server score, and with no server score there is no card", () => {
    show({ isPro: false, candidate: null, job: { ...job, matchScore: 91, scoreRevision: "v.p.abc" } });
    expect(document.body.textContent).not.toContain("91%");
    expect(screen.queryByTestId("desktop-match-score")).toBeNull();
    cleanup();
    show({ isPro: false, candidate: null, job: { ...job, matchScore: null } });
    expect(screen.queryByTestId("desktop-match-score")).toBeNull();
  });

  it("guest (no candidate): upload prompt only", () => {
    show({ candidate: null, isPro: false });
    expect(screen.queryByTestId("mobile-match-score")).toBeNull();
    expect(screen.getByTestId("mobile-match-resume-prompt").getAttribute("data-state")).toBe("none");
  });
});

describe("detail job type presentation is truthful", () => {
  it("a stored contract type shows Contract, a placeholder or empty type shows no type row, never Full-time", () => {
    show({ job: { ...job, type: "contract" } });
    expect(document.body.textContent).toContain("Contract");
    expect(document.body.textContent).not.toContain("Full-time");
    cleanup();
    for (const t of ["", "other", "job"]) {
      show({ job: { ...job, type: t } });
      expect(document.body.textContent).not.toMatch(/Full-time|\bother\b/);
      cleanup();
    }
  });
});

describe("Company type: the third named part, from real company-category data", () => {
  const withCategory = (category: string): LiveJob => ({ ...job, company_category: category });

  it("reads 100% when the employer's type is one the reader targets", () => {
    show({ job: withCategory("MNC_BIGTECH"), preferredCompanyTypes: ["MNC_BIGTECH"] });
    const bar = screen.getByLabelText("Company type sub-score");
    expect(Number(bar.getAttribute("aria-valuenow"))).toBe(100);
    expect(bar.parentElement?.textContent).toContain("100%");
  });

  it("reads 0% when the employer's type is not one the reader targets", () => {
    show({ job: withCategory("OTHER_STARTUPS"), preferredCompanyTypes: ["MNC_BIGTECH"] });
    expect(Number(screen.getByLabelText("Company type sub-score").getAttribute("aria-valuenow"))).toBe(0);
  });

  it("says Unknown, never 0%, when the row carries no company category", () => {
    show({ job: withCategory(""), preferredCompanyTypes: ["MNC_BIGTECH"] });
    const bar = screen.getByLabelText("Company type sub-score");
    // The attribute must be ABSENT, not 0: `Number(getAttribute(...))` is 0 for null, which is how the first
    // version of this test passed while a screen reader was still being told "0 percent".
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(bar.getAttribute("aria-valuetext")).toBe("Unknown");
    expect(bar.parentElement?.textContent).toContain("Unknown");
    expect(bar.parentElement?.textContent).not.toContain("0%");
  });

  it("says Unknown when the reader has chosen no company types", () => {
    show({ job: withCategory("MNC_BIGTECH"), preferredCompanyTypes: [] });
    const bar = screen.getByLabelText("Company type sub-score");
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(bar.getAttribute("aria-valuetext")).toBe("Unknown");
    expect(bar.parentElement?.textContent).toContain("Unknown");
  });
});

// The verdict rule lives in two surfaces. The card's slot was fixed to print a verdict only alongside a computed
// score; this pins the same guarantee on the detail, so "it cannot happen because of how it renders today" stops being
// the only thing holding it up (owner, 13 Dec).
describe("the detail prints a verdict only when it has a score to explain", () => {
  const verdicts = () => Object.values(MATCH_TIER_SENTENCE_LABEL);

  it("no computed score: no verdict anywhere in the panel", () => {
    show({ job: { ...job, matchScore: null }, candidate: null, isPro: false, resumeState: "none" });
    for (const verdict of verdicts()) {
      expect(document.body.textContent || "").not.toContain(verdict);
    }
  });

  it("a computed score: the verdict that belongs to that number, from the one table", () => {
    show({ job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { role: 80, location: 67, level: 50, jobType: 100, recency: 40 } }, isPro: false, candidate: null });
    expect(document.body.textContent || "").toContain(MATCH_TIER_SENTENCE_LABEL[matchTier(62)!]);
    for (const verdict of verdicts()) {
      if (verdict !== MATCH_TIER_SENTENCE_LABEL[matchTier(62)!]) expect(document.body.textContent || "").not.toContain(verdict);
    }
  });
});

// Owner, 13 Dec: the same rule on the detail - a computed 0 is not a percentage worth printing, and "0% / Fair match"
// is the contradiction the card already stopped making. The unscored wording is the existing one; no new copy.
describe("the detail never prints 0% or a verdict for a computed zero", () => {
  it("a score of exactly 0 shows the existing unscored wording, not 0%", () => {
    show({ job: { ...job, matchScore: 0, scoreRevision: "v.f.abc", matchBreakdown: { role: 0, location: 0, level: 0, jobType: 0, recency: 0 } }, isPro: false, candidate: null, resumeState: "none" });
    const text = document.body.textContent || "";
    expect(text).not.toMatch(/0\s*%/);
    expect(text).toContain("Match details aren");
    for (const verdict of Object.values(MATCH_TIER_SENTENCE_LABEL)) expect(text).not.toContain(verdict);
  });
});

describe("Industry match: the sector axis, from companies.industry", () => {
  const withIndustry = (industry: string): LiveJob => ({ ...job, company_industry: industry });

  it("reads 100% when the employer's sector is one the reader targets", () => {
    show({ job: withIndustry("healthcare"), preferredIndustries: ["healthcare", "ai-ml"] });
    const bar = screen.getByLabelText("Industry match sub-score");
    expect(Number(bar.getAttribute("aria-valuenow"))).toBe(100);
    expect(bar.parentElement?.textContent).toContain("100%");
  });

  it("reads 0% when the sector is known and not one the reader targets", () => {
    show({ job: withIndustry("logistics"), preferredIndustries: ["healthcare"] });
    expect(Number(screen.getByLabelText("Industry match sub-score").getAttribute("aria-valuenow"))).toBe(0);
  });

  it("says Unknown, never 0%, when the company has no industry", () => {
    show({ job: withIndustry(""), preferredIndustries: ["healthcare"] });
    const bar = screen.getByLabelText("Industry match sub-score");
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(bar.getAttribute("aria-valuetext")).toBe("Unknown");
  });
});
