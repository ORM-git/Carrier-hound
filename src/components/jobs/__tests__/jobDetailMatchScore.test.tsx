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
import { MATCH_TIER_SENTENCE_LABEL, NO_MATCH_LABEL, matchTier } from "@/lib/jobs/matchLabel";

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

function show(props: { job?: LiveJob; candidate?: CandidateProfile | null; isPro?: boolean; resumeState?: ResumeState; preferredCompanyTypes?: string[] }) {
  return render(
    <JobDetailView job={props.job ?? job} candidate={props.candidate === undefined ? candidate() : props.candidate} user={null}
      isPro={props.isPro ?? true} isSaved={false} onSave={() => {}} onApply={() => {}} onBack={() => {}}
      {...(props.resumeState ? { resumeState: props.resumeState } : {})}
      {...(props.preferredCompanyTypes ? { preferredCompanyTypes: props.preferredCompanyTypes } : {})} />,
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
    expect(document.body.textContent).not.toMatch(/industry/i);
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
    // Four parts: the third named part is Company type. The score row carries only the components the score is
    // actually computed from, and industry is a filter axis with no weight in the formula (owner, 14 Dec) - a
    // label there would claim an industry match that was never measured.
    expect(bars.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Experience Level sub-score",
      "Skill sub-score",
      "Company type sub-score",
      "Role Match sub-score",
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
      expect(Number(bar.getAttribute("aria-valuenow"))).toBe(expected[i]);
      const fill = bar.firstElementChild as HTMLElement;
      expect(fill.style.width).toBe(`${expected[i]}%`);
    });
  });

  it("desktop: Free without a resume sees the overall % and the preference breakdown, values match the bar widths", () => {
    show({
      isPro: false, candidate: null,
      job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { skills: 100, experience: 50, seniority: 67, industry: 80, recency: 40 } },
    });
    const desktop = screen.getByTestId("desktop-match-score");
    expect(desktop.textContent).toContain("62%");
    const pref = screen.getByTestId("desktop-pref-subscores");
    const bars = within(pref).getAllByRole("progressbar");
    // Owner, 14 Dec (second shape): four parts, in the order the phone draws them, all four every time. The 13 Dec
    // rule behind this assertion ("only 3 dikhao overall jitna ata he") was written for the six-part preference
    // score; against four resume parts it dropped the lowest one, so a reader saw the number and three quarters of
    // its explanation. Experience 50 is exactly the part it used to hide here.
    expect(bars.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Skills sub-score", "Experience sub-score", "Seniority sub-score", "Industry sub-score",
    ]);
    const expected = [100, 50, 67, 80];
    bars.forEach((bar, i) => {
      expect(Number(bar.getAttribute("aria-valuenow"))).toBe(expected[i]);
      expect((bar.firstElementChild as HTMLElement).style.width).toBe(`${expected[i]}%`);
    });
    expect(pref.textContent).not.toContain("Job type");
    expect(screen.getByTestId("desktop-match-resume-nudge")).toBeTruthy();
  });

  it("desktop breakdown is labelled Role Match, never Industry", () => {
    show({});
    const desktop = screen.getByTestId("desktop-match-score");
    expect(desktop.textContent).toContain("Role Match");
    // The score row shows the components the score is computed from. Industry is a filter axis with no weight in
    // the formula, so it has no bar here (owner, 14 Dec).
    expect(desktop.textContent).not.toMatch(/industry/i);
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
    show({ job: { ...job, matchScore: 95, scoreRevision: "v.p.abc", matchBreakdown: { skills: 0, experience: 0, seniority: 0, industry: 0, recency: 0 } } });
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

  it("the tiles are the resume's four parts: each is drawn, and a part the job does not state is not drawn as a zero", () => {
    // Owner, 14 Dec (second shape): there is no separate "Resume" bonus any more - skills, experience, seniority and
    // industry ARE the number, so each gets its own bar and none of them can hide behind another.
    show({ job: { ...job, matchScore: 95, scoreRevision: "v.p.abc", matchBreakdown: { skills: 40, experience: 30, seniority: 10, industry: 5, recency: 5 } } });
    const bars = screen.getByTestId("desktop-pref-subscores");
    // All four, including the smallest: industry 5 is a part of the number and stays on screen.
    for (const label of ["Skills", "Experience", "Seniority", "Industry"]) {
      expect(within(bars).getByText(label)).toBeTruthy();
    }
    expect(within(bars).queryByText("Resume")).toBeNull();
  });

  it("a part the job does not state is never named as a zero in the bars", () => {
    // Owner, 14 Dec: "not stated" is not 0%. The tile row says so in words; the contribution bars simply do not name it.
    show({ job: { ...job, matchScore: 74, scoreRevision: "v.p.abc", matchBreakdown: { skills: 100, experience: null, seniority: 100, industry: 100, recency: 9 } } });
    const bars = screen.getByTestId("desktop-pref-subscores");
    // The unstated part keeps its row and says so in words; what it must never do is render as a 0% bar.
    expect(within(bars).getAllByRole("progressbar")).toHaveLength(4);
    expect(within(bars).getByText("Experience")).toBeTruthy();
    // Owner, 15 Dec: the value slot carries a dash; the words moved to the line under the part.
    expect(within(bars).getByText("—")).toBeTruthy();
    expect(within(bars).getByText("Not stated")).toBeTruthy();
    const experienceBar = within(bars).getAllByRole("progressbar")
      .find((b) => b.getAttribute("aria-label") === "Experience sub-score")!;
    expect(experienceBar.getAttribute("aria-valuenow")).toBeNull();
    expect(experienceBar.getAttribute("aria-valuetext")).toBe("—");
  });

  it("an unstated tile names the side the scorer recorded, never a guess made here", () => {
    // Owner, 14 Dec: "not stated" alone leaves the reader to work out whether the job or their resume is the missing
    // side. The scorer records it (breakdown.unstated) and the tile repeats it.
    // Owner, 15 Dec: in the line under the part, in plain words - the value slot itself is a dash, never a sentence.
    show({ job: { ...job, matchScore: 74, scoreRevision: "v.p.abc", matchBreakdown: { skills: 100, experience: null, seniority: 100, industry: 100, recency: 9, unstated: { experience: "job" } } } });
    expect(within(screen.getByTestId("mobile-pref-score")).getByText("Posting doesn't list this")).toBeTruthy();
    expect(within(screen.getByTestId("mobile-pref-score")).queryByText("Not stated by this job")).toBeNull();
    cleanup();

    show({ job: { ...job, matchScore: 74, scoreRevision: "v.p.abc", matchBreakdown: { skills: 100, experience: null, seniority: 100, industry: 100, recency: 9, unstated: { experience: "resume" } } } });
    expect(within(screen.getByTestId("mobile-pref-score")).getByText("Your resume doesn't state this")).toBeTruthy();
    cleanup();

    // An older row that carries no side keeps the plain words rather than inventing one.
    show({ job: { ...job, matchScore: 74, scoreRevision: "v.p.abc", matchBreakdown: { skills: 100, experience: null, seniority: 100, industry: 100, recency: 9 } } });
    const plain = screen.getByTestId("mobile-pref-score");
    expect(within(plain).getByText("Not stated")).toBeTruthy();
    expect(within(plain).queryByText("Not stated by this job")).toBeNull();
    expect(within(plain).queryByText("Posting doesn't list this")).toBeNull();
  });

  it("shows the job's own level when the reader's side is the one that is unknown", () => {
    // Owner, 15 Dec: "idhar senior diya he tume fir b zero likha he". The job states Senior in its title, so the tile
    // shows that fact and where it came from instead of a dash.
    show({ job: { ...job, title: "Senior CPQ Developer", matchScore: 74, scoreRevision: "v.p.abc", matchBreakdown: { skills: 100, experience: 50, seniority: null, industry: 100, recency: 9, unstated: { seniority: "resume" } } } });
    const tile = within(screen.getByTestId("mobile-pref-score"));
    expect(tile.getByText("Senior")).toBeTruthy();
    expect(tile.getByText("from the job title")).toBeTruthy();
    cleanup();

    // A title with no level word states nothing, so the tile keeps the dash rather than inventing "Mid-Senior".
    show({ job: { ...job, title: "CPQ Developer", matchScore: 74, scoreRevision: "v.p.abc", matchBreakdown: { skills: 100, experience: 50, seniority: null, industry: 100, recency: 9, unstated: { seniority: "resume" } } } });
    const plainTile = within(screen.getByTestId("mobile-pref-score"));
    expect(plainTile.queryByText("Mid-Senior")).toBeNull();
    expect(plainTile.getByText("Your resume doesn't state this")).toBeTruthy();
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
    // Owner, 15 Dec: the detail prints no "broader match" copy either; the provenance is data, not page copy.
    expect(screen.queryByTestId("detail-broader-match")).toBeNull();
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
    // Owner, 14 Dec: the score is the resume and nothing else, and he rejected role/location/job type/recency as inputs.
    // The old copy promised a preference-based score the reader could "sharpen", which described a model we no longer
    // run and sat above a block that renders no number at all. Both widths now say the one true thing: no resume, no
    // score. The wording matches the card's family so the two surfaces do not tell a reader different stories.
    expect(screen.getByTestId("mobile-match-resume-prompt").textContent).toContain("Upload your resume to get the score");
    expect(screen.getByTestId("mobile-match-resume-prompt").textContent).not.toContain("preferences");
    expect(screen.getByTestId("desktop-match-resume-prompt").textContent).toContain("Upload your resume to get the score");
    expect(screen.getByTestId("desktop-match-resume-prompt").textContent).not.toContain("preferences");
    expect(screen.getByTestId("desktop-match-resume-prompt").textContent).not.toContain("job type");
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
      job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { skills: 100, experience: 50, seniority: 67, industry: 80, recency: 40 } },
    });
    const section = screen.getByTestId("mobile-pref-score");
    expect(screen.queryByTestId("mobile-match-score")).toBeNull();
    expect(tileTexts(section)).toEqual(["62% Good match", "100% Skills", "50% Experience", "67% Seniority", "80% Industry"]);
    expect(screen.getByTestId("mobile-match-resume-nudge")).toBeTruthy();
  });

  it("Free with a confirmed resume and a server Free-tier score: the three resume sub-scores stay masked even when a breakdown is sent", () => {
    show({
      isPro: false,
      job: { ...job, matchScore: 62.4, scoreRevision: "v.f.abc", matchBreakdown: { skills: 87.6, experience: 50.4, seniority: 67.5, industry: 80.2, recency: 40.6 } },
    });
    const section = screen.getByTestId("mobile-match-score");
    expect(tileTexts(section)).toEqual(["62% Good match", "••% Experience Level", "••% Skill", "••% Role Match"]);
    expect(screen.queryByTestId("desktop-pref-subscores")).toBeNull();
    expect(screen.queryByTestId("mobile-match-resume-nudge")).toBeNull();
  });


  it("tells a Free reader why the four part tiles are masked, and says nothing to a Pro reader", () => {
    // The owner's own shape: an overall number on screen and four "••%" under it, with nothing saying why.
    show({ isPro: false, job: { ...job, matchScore: 62.4, scoreRevision: "v.f.abc" } });
    expect(screen.getByTestId("part-scores-paid-plan").textContent).toBe("Part scores come with a paid plan.");
    cleanup();

    show({ isPro: true, job: { ...job, matchScore: 62.4, scoreRevision: "v.f.abc" } });
    expect(screen.queryByTestId("part-scores-paid-plan"), "a Pro reader's parts are visible; the sentence would be false").toBeNull();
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
      job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { skills: 100, experience: 50, seniority: 67, industry: 80, recency: 40 } },
    });
    // The feed is scoring this viewer with the resume they uploaded at onboarding; the detail used to say "Add a
    // resume to sharpen it" because it only ever read candidate_profiles.
    expect(screen.queryByTestId("mobile-match-resume-nudge")).toBeNull();
    expect(screen.queryByTestId("desktop-match-resume-nudge")).toBeNull();
    // The browser breakdown still needs the rich confirmed fields, which this door does not produce.
    const section = screen.getByTestId("mobile-pref-score");
    expect(tileTexts(section)).toEqual(["62% Good match", "100% Skills", "50% Experience", "67% Seniority", "80% Industry"]);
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
      job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { skills: 100, experience: 50, seniority: 67, industry: 80, recency: 40 } },
    });
    const desktop = screen.getByTestId("desktop-match-score");
    expect(desktop.textContent).toContain("62%");
    expect(desktop.textContent).toContain("Good match");
    // Four parts, in order, whatever their size (owner, 14 Dec). Recency is not a part of the number at all: it
    // only breaks ties in the feed's order.
    for (const label of ["Skills", "Experience", "Seniority", "Industry"]) {
      expect(desktop.textContent).toContain(label);
    }
    expect(desktop.textContent).not.toContain("Recency");
    for (const label of ["Experience Level", "Role Match"]) {
      expect(desktop.textContent).not.toContain(label);
    }
    // The fit sub-score is called "Skill"; the resume part beside it is "Skills". Only the fit label is the leak.
    expect(desktop.textContent).not.toMatch(/\bSkill\b/);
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
    show({ job: { ...job, matchScore: 62, scoreRevision: "v.f.abc", matchBreakdown: { skills: 100, experience: 50, seniority: 67, industry: 80, recency: 40 } }, isPro: false, candidate: null });
    expect(document.body.textContent || "").toContain(MATCH_TIER_SENTENCE_LABEL[matchTier(62)!]);
    for (const verdict of verdicts()) {
      if (verdict !== MATCH_TIER_SENTENCE_LABEL[matchTier(62)!]) expect(document.body.textContent || "").not.toContain(verdict);
    }
  });
});

// Owner, 13 Dec: the same rule on the detail - a computed 0 is not a percentage worth printing, and "0% / Good match"
// is the contradiction the card already stopped making. The unscored wording is the existing one; no new copy.
describe("the detail prints a computed zero as a zero, never as a missing number", () => {
  it("a score of exactly 0 shows 0% under its own word, with no band verdict", () => {
    // Owner, 14 Dec: the card prints 0% for this row, so the panel must not answer "not available" for the same
    // number - two surfaces disagreeing about one score is worse than either wording. What the old rule was right
    // about is the contradiction of "0% / Fair match", so a zero gets its own label and never a band verdict.
    show({ job: { ...job, matchScore: 0, scoreRevision: "v.f.abc", matchBreakdown: { skills: 0, experience: 0, seniority: 0, industry: 0, recency: 0 } }, isPro: false, candidate: null, resumeState: "none" });
    const text = document.body.textContent || "";
    expect(text).toMatch(/0\s*%/);
    expect(text).toContain(NO_MATCH_LABEL);
    for (const verdict of Object.values(MATCH_TIER_SENTENCE_LABEL)) expect(text).not.toContain(verdict);
  });
});
