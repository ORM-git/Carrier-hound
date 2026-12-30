// @vitest-environment jsdom
// Owner, 13 Dec, measured live: with an excluded skill on an onboarded profile the route's pool ran long, the cheap
// fallback served rows, the profile gate rejected all of them, and the page painted "Couldn't load jobs" over a list
// that existed. The route now ships those rows. This pins the page half: rows in hand render, with one line saying
// the set is wider than the filters, and the failure block is kept for a degraded answer that carries nothing.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
// Do not remove: this mock is what makes the "no scorable resume" cell a cell. The harness's client fails every read, and a
// failed read used to look the same as no resume, so the cell passed without testing the reader it names (row 409).
// A mutable holder so one cell can be a reader who HAS a resume. Every other cell here is the no-resume reader, and
// without a way to flip it the "a Pro reader with a resume still prints the number" guard could not exist in this file.
const { resumePresence } = vi.hoisted(() => ({ resumePresence: { current: null as unknown } }));
vi.mock("@/lib/resume/presence", async () => {
  const actual = await vi.importActual<typeof import("@/lib/resume/presence")>("@/lib/resume/presence");
  resumePresence.current = actual.NO_ONBOARDING_RESUME;
  return { ...actual, fetchOnboardingResumePresence: async () => resumePresence.current as never };
});
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  // Every cell in this file is the Pro reader with no resume unless it says otherwise.
  resumePresence.current = { hasUpload: false, usable: false, storagePath: null };
});
afterEach(() => {
  cleanup();
});

describe("a relaxed answer served newest-first", () => {
  // 29 Dec 2026, re-cut on #4147. Two independent facts reach the same line above the cards: the page gave up one of
  // the reader's filters, and the answer was served in recency order. The recency branch returns early, so the relaxed
  // line must live outside it - this is the combination that would drop it silently.
  // The control for the cell below, and the one that actually pins the page's wiring: a relaxed answer that is NOT
  // recency-ordered must still raise the notice. Without this, the combination cell passes on the recency line alone
  // and a page that stopped reading `relaxed` would stay green.
  it("raises the notice for a relaxed answer even when the order is the reader's own", async () => {
    h.transport = async () => ({
      ...page([fixtureJob(1, { matchScore: 68 })], false, 1),
      order: "ranked",
      relaxed: { rungs: ["job_type"], labels: ["Job type"] },
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("feed-relaxed")).toBeTruthy());
    expect(screen.getByTestId("feed-relaxed").textContent).toContain("Job type");
  });

  it("renders the relaxed line and the recency line together", async () => {
    h.transport = async () => ({
      ...page([fixtureJob(1, { matchScore: 68 })], false, 1),
      order: "recency",
      relaxed: { rungs: ["job_type"], labels: ["Job type"] },
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("feed-relaxed")).toBeTruthy());
    expect(screen.getByTestId("feed-relaxed").textContent).toContain("Job type");
    expect(screen.getByTestId("feed-degraded-recency")).toBeTruthy();
  });
});

describe("a degraded feed answer that carries rows", () => {
  // Owner, 14 Dec: only the deadline fallback raises this notice now. A pool fallback that widened the list carries
  // ranked, scored rows, and those rows say so themselves with their own "Broader match" pill, so the page shows no
  // banner for them (pinned in the next test). This one is the shape the service still produces: reason
  // deadline-fallback, which never ranked anything and so cannot mark its rows.
  /**
   * Owner walk, 19 Dec: the deadline answer arrived scored (68/68/68/56/56/56/50, nothing "Not scored yet") under a
   * line that said the ranking had failed. The ranking did happen; what did not is the reader's own order, and the
   * notice keeps saying that - the 14 Dec rule that the reader is told why the order is not theirs - while dropping
   * the claim that was false.
   */
  it("tells a scored deadline page it is the newest jobs, not a ranking that failed", async () => {
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    h.transport = async () => ({
      ...page([fixtureJob(1, { matchScore: 68 }), fixtureJob(2, { matchScore: 56 })], false, 2),
      widerSet: true,
      degradedReason: "deadline-fallback",
    });
    render(<JobsPage />);
    await flush();

    const line = await screen.findByTestId("feed-degraded-deadline");
    expect(line.textContent).toMatch(/newest jobs rather than your ranked matches/i);
    expect(line.textContent).not.toMatch(/could not be ranked in time/i);
    // The disclosure and the recovery both stay: the order is not theirs, and Try again is what can fix that.
    expect(screen.getByTestId("feed-degraded-retry")).not.toBeNull();
  });

  /**
   * Owner walk, 19 Dec: after a resume upload whose parse failed, the deadline-fallback page carried two stories -
   * "This list could not be ranked in time" above cards that said "Upload your resume to get the score" - and a
   * retry cleared the line while the cards kept theirs. A reader with no scorable resume was never rankable, so the
   * ranking story is false for them and the card's sentence is the one that stands.
   */
  it("does not tell a reader with no scorable resume that the ranking timed out", async () => {
    h.user = { id: "fx-nofree", email: "nofree@example.invalid" };
    h.isPro = true;
    // No candidate profile behind the resume: the state a failed parse leaves (unconfirmed/none).
    h.candidateProfile = async () => null;
    h.transport = async () => ({
      ...page([fixtureJob(1), fixtureJob(2)], false, 2),
      widerSet: true,
      degradedReason: "deadline-fallback",
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    // One story, and it is the card's: the line above the list no longer claims a ranking timed out.
    const line = await screen.findByTestId("feed-degraded-deadline");
    expect(line.textContent).not.toMatch(/could not be ranked in time/i);
    expect(line.textContent).toMatch(/match score needs your resume/i);
    expect(document.body.textContent).not.toMatch(/could not be ranked in time/i);
    expect(document.body.textContent).toMatch(/Upload your resume to see the score/i);
    // Recovery is not what changes: the retry is still offered on that page.
    expect(screen.getByTestId("feed-degraded-retry")).not.toBeNull();
  });

  it("says why a deadline fallback could not be ranked, and still renders its rows", async () => {
    // A reader whose resume can be scored: the ranking story is true for them (and is the only story they get,
    // since their cards carry a number rather than the upload prompt).
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    h.transport = async () => ({
      ...page([fixtureJob(1), fixtureJob(2)], false, 2),
      widerSet: true,
      degradedReason: "deadline-fallback",
    });
    render(<JobsPage />);
    await flush();

    const marker = await screen.findByTestId("feed-degraded-wider");
    expect(marker.textContent).toMatch(/could not be ranked in time/i);
    // Owner, 16 Dec: the page may not claim a score or a salary is missing - the deadline answer scores every row it
    // serves, and a Pro reader's rows on it carry salary (measured on the route harness).
    expect(marker.textContent).toMatch(/recent jobs instead/i);
    expect(marker.textContent).not.toMatch(/missing/i);
    // The rows are on screen, and the failure block is not.
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    expect(document.body.textContent).not.toContain("Couldn't load jobs");
  });

  // The other half, and the one that used to be wrong: a pool fallback that widened the list raises no notice at all.
  // Its rows are the answer and they carry the marking; nothing above them speaks.
  it("shows no notice for a pool fallback that widened the list, and keeps its rows", async () => {
    h.transport = async () => ({ ...page([fixtureJob(1), fixtureJob(2)], false, 2), isDegraded: true });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
    expect(screen.queryByTestId("feed-degraded-deadline")).toBeNull();
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    expect(document.body.textContent).not.toContain("wider than your filters");
  });

  // Owner, 14 Dec: a row the server served in a fallback answer is never re-filtered on the client. A deadline-fallback
  // row carries no provenance at all, so the page's own filter could not prove it matched the reader's country and
  // dropped it - rows the reader was sent disappeared with nothing on screen. This one is in the US, the reader's
  // country is IN, and it must still render.
  it("renders a fallback row that does not match the reader's own filter literally", async () => {
    window.history.replaceState(null, "", "/jobs?country=IN");
    h.transport = async () => ({
      ...page([fixtureJob(1, { country: "US", location: "Boston, MA" })], false, 1),
      isDegraded: true,
      degradedReason: "deadline-fallback",
      entitlementUnknown: true,
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBe(1));
    expect(document.querySelector('[data-job-id="fx-1"]')).toBeTruthy();
  });

  it("still shows the failure block when the degraded answer carried no rows", async () => {
    h.transport = async () => ({
      jobs: [],
      totalCount: null,
      nextCursor: null,
      hasNextPage: false,
      isDegraded: true,
      error: "degraded",
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("search-degraded-state")).toBeTruthy());
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
  });

  // Owner, 13 Dec: every served row prints its number, wider-than-filters answers included, because the route orders a
  // degraded page by the number each row prints (route.ts, displayOrdered: "order by that number, so the list agrees
  // with the numbers on its cards"). The 12 Dec suppression is what that replaced: it hid a number the sort had
  // started using.
  //
  // 29 Dec 2026: the cells below are the ONE state where that no longer holds. A Pro reader with no resume gets
  // "Upload your resume to see the score." in the score's own slot instead of the number, on a wider-than-filters row
  // and on a clean one alike, and that is a deliberate exception to the 13 Dec rule rather than drift. The numberless
  // wider set is a different state and is pinned separately below: it still shows the unavailable state, never 0, and
  // it never shows the add-a-resume prompt, because a resume cannot change a list that was never ranked against the
  // reader. A Pro reader who HAS a resume still prints the number - the last cell in this describe is that guard.
  it("gives a Pro reader with no resume the sentence, not the number, on a wider-than-filters row", async () => {
    h.transport = async () => ({
      ...page([fixtureJob(1, { matchScore: 50 } as never), fixtureJob(2, { matchScore: 50 } as never)], false, 2),
      widerSet: true,
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    // Owner, 29 Dec 2026, verbatim: "If nhi he to wahan likhdo ki upload your resume to see the score." That
    // instruction supersedes the 13 Dec rule that every served row prints its number, for THIS ONE STATE only: a Pro
    // reader with no resume gets the sentence in the score's own slot and no number. Free is untouched and still shows
    // the preview number. This is a deliberate exception, not drift - do not "restore" the 50% here without asking.
    expect(document.body.textContent).toContain("Upload your resume to see the score.");
    expect(document.body.textContent).not.toMatch(/50\s*%/);
    expect(document.body.textContent).not.toContain("Scored on your preferences");
    expect(document.body.textContent).not.toContain("+Score");
  });

  // The one numberless wider set left is the emergency deadline read: it answers without the reader's answers, so
  // nothing was scored. That row shows the explicit unavailable state, never the add-a-resume prompt, because a resume
  // cannot change a list that was never ranked against the reader.
  it("says so honestly, never 0 and never a prompt, when a wider set carries no number", async () => {
    // Owner, 13 Dec, verbatim: "Score dikhaoo sabka dikhao ... only 3 dikhao overall jitna ata he and baki 3 jisme
    // jyada hoane". The unavailable tile and the add-a-resume prompt are both gone: a row the server could not score
    // prints 0, so no card can show an empty score slot.
    h.transport = async () => ({
      ...page([fixtureJob(1, { matchScore: null } as never)], false, 1),
      widerSet: true,
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    // Owner, 13 Dec: the card never prints 0, and never a prompt. A row nobody scored gets the honest sentence.
    expect(document.body.textContent).not.toContain("0%");
    expect(screen.queryAllByTestId("card-score-unavailable").length).toBeGreaterThan(0);
    // Duet, 28 Dec 2026: the preview number belongs to a Free reader's empty slot. `showPreviewScore` carries `!isPro`,
    // and this cell's reader is a Pro account, so the preview must be absent here rather than present.
    expect(screen.queryAllByTestId("card-score-preview").length).toBe(0);
    expect(document.body.textContent).not.toContain("PREVIEW SCORE");
    // Duet: the owner's "Pro keeps the upload link" is pinned on this path too.
    expect(document.querySelector('a[href="/resume"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain("Scored on your preferences");
    expect(document.body.textContent).not.toContain("+Score");
  });

  // The other half of the same proof: a reader who HAS a resume keeps printing the numbers. Without this, a change that
  // hid every score for every Pro reader would still pass the cells above. This is the one cell in the file whose
  // reader has a resume, which is why it is the guard: every other cell here is a Pro reader with no resume.
  it("gives that same reader the sentence, not the number, on a clean answer too", async () => {
    h.transport = async () => page([fixtureJob(1, { matchScore: 50 } as never), fixtureJob(2, { matchScore: 50 } as never)], false, 2);
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    // Same owner instruction and the same one-state exception as the cell above: the reader has no resume and is on
    // Pro, so the score slot carries the sentence rather than the number, on a clean answer as well as a wider one.
    expect(document.body.textContent).toContain("Upload your resume to see the score.");
    expect(document.body.textContent).not.toMatch(/MATCH/);
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
  });

  it("still prints the number for a Pro reader who has a resume", async () => {
    // The guard the comment above claims: the sentence is for the reader with no resume, not for every Pro reader. Flip
    // the one thing that differs and the number must come back, or a change that hid every Pro score would pass the
    // cells above without a single red.
    resumePresence.current = { hasUpload: true, usable: true, storagePath: "resumes/fx-pro/cv.pdf" };
    h.transport = async () => page([fixtureJob(1, { matchScore: 50 } as never), fixtureJob(2, { matchScore: 50 } as never)], false, 2);
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    expect(document.body.textContent).toMatch(/50\s*%/);
    expect(document.body.textContent).not.toContain("Upload your resume to see the score.");
  });
});

describe("an answer served newest-first while the reader asked for matches", () => {
  // Main, 29 Dec 2026: the route has published `order` on every answer all along and the page never read it, so a
  // healthy answer that was simply ordered by recency printed its scores under no line at all. The line is the
  // deadline branch's own sentence, not new copy.
  it("says so even when nothing was degraded", async () => {
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    h.transport = async () => ({
      ...page([fixtureJob(1, { matchScore: 68 }), fixtureJob(2, { matchScore: 56 })], false, 2),
      order: "recency" as const,
    });
    render(<JobsPage />);
    await flush();

    const line = await screen.findByTestId("feed-degraded-recency");
    expect(line.textContent).toMatch(/newest jobs rather than your ranked matches/i);
    expect(screen.queryByTestId("feed-degraded-deadline")).toBeNull();
  });

  it("says nothing when the answer is in the order the reader asked for", async () => {
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    h.transport = async () => ({
      ...page([fixtureJob(1, { matchScore: 68 }), fixtureJob(2, { matchScore: 56 })], false, 2),
      order: "ranked" as const,
    });
    render(<JobsPage />);
    await flush();

    // The list really rendered: a null notice on an empty page would prove nothing.
    expect((await screen.findAllByTestId("job-card")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("feed-degraded-recency")).toBeNull();
  });

  it("never raises it for the reader's own newest sort", async () => {
    window.history.replaceState(null, "", "/jobs?sort=newest");
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    h.transport = async () => ({
      ...page([fixtureJob(1, { matchScore: 68 }), fixtureJob(2, { matchScore: 56 })], false, 2),
      order: "recency" as const,
    });
    render(<JobsPage />);
    await flush();

    // The list really rendered: a null notice on an empty page would prove nothing.
    expect((await screen.findAllByTestId("job-card")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("feed-degraded-recency")).toBeNull();
  });
});
