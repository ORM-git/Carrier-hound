// @vitest-environment jsdom
// Owner report 15 Dec: his own signed-in page printed 25 "Not scored yet" tiles, which reads as "you match
// nothing". The route stamps scoreBasis "not-computed" on rows it could not score, so a whole page of them is
// the route's per-user answers read coming back empty, not a list of bad jobs.
//
// The patch retries such a page once per query key and, if it is still zero, says so above the cards. The
// retry is the risky half: an unguarded retry against a route that cannot score this reader is a request loop
// on his own API. Both halves are asserted here, at the page level, where the bootstrap actually runs.
//
// The trigger is the server's own stamp on every row, not the absence of a number. A page whose rows carry no
// score field at all is a page with no scores, not a failure, and it must get neither the retry nor the notice:
// reading absence as failure is what put both on pages that had nothing wrong with them.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

// The onboarding door's answer, controllable per test. It is what tells a parsed-but-unusable resume ("unconfirmed")
// apart from no resume at all ("none"), and those two are the difference this file's last case rests on.
let presenceHasUpload = false;
vi.mock("@/lib/resume/presence", async () => {
  const actual = await vi.importActual<any>("@/lib/resume/presence");
  return {
    ...actual,
    fetchOnboardingResumePresence: async () =>
      presenceHasUpload ? { hasUpload: true, usable: false, storagePath: "fixtures/resume.pdf" } : actual.NO_ONBOARDING_RESUME,
  };
});

import JobsPage from "@/app/jobs/page";

const USER = { id: "fx-scores-user", email: "fixture@example.invalid" };
// A confirmed profile is what makes this reader someone a retry can help: resumeState resolves off confirmedAt, and
// the page-level line is kept exactly for this case (a reader with a resume whose rows still came back unscored).
const PROFILE = { id: "fx-profile", skills: ["SQL"], preferredRoles: ["Analyst"], jobTitles: ["Analyst"], experienceLevel: "mid", confirmedAt: "2026-12-01T00:00:00.000Z" };

const unscored = (i: number) => fixtureJob(i, { matchScore: null, scoreBasis: "not-computed" } as any);
const scored = (i: number, score = 84) => fixtureJob(i, { matchScore: score, scoreBasis: "computed" } as any);

const settle = async () => {
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = USER;
  h.candidateProfile = async () => PROFILE as any;
  presenceHasUpload = false;
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a signed-in page the server stamped unscored", () => {
  it("retries once, then says so above the cards instead of looping", async () => {
    let calls = 0;
    h.transport = async () => {
      calls += 1;
      // Every answer is stamped not-computed: the route cannot score this reader, which is the case the guard is for.
      return page([unscored(1), unscored(2)], false, 2);
    };

    render(<JobsPage />);
    await settle();

    // The first request, and exactly one automatic retry.
    expect(calls).toBe(2);

    // The guard: give it time to fire again if it were going to, and it must not.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await settle();
    expect(calls).toBe(2);

    // And the list says what is missing rather than leaving the tiles to explain themselves.
    expect(screen.getByTestId("feed-degraded-scores").textContent).toMatch(/without a match score/i);
    expect(screen.getAllByTestId("job-card").length).toBeGreaterThan(0);
  }, 20000);

  it("stops at the retry when the second answer is scored, and shows no notice", async () => {
    let calls = 0;
    h.transport = async () => {
      calls += 1;
      return calls === 1 ? page([unscored(1), unscored(2)], false, 2) : page([scored(1), scored(2)], false, 2);
    };

    render(<JobsPage />);
    await settle();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
    await settle();

    expect(calls).toBe(2);
    expect(screen.queryByTestId("feed-degraded-scores")).toBeNull();
    expect(screen.getAllByTestId("job-card").length).toBe(2);
  }, 20000);

  it("does not retry a guest page, which has no per-user answers to read", async () => {
    h.user = null;
    let calls = 0;
    h.transport = async () => {
      calls += 1;
      return page([unscored(1)], false, 1);
    };

    render(<JobsPage />);
    await settle();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await settle();

    expect(calls).toBe(1);
    expect(screen.queryByTestId("feed-degraded-scores")).toBeNull();
  }, 20000);

  it("leaves a page alone when its rows carry no score field at all", async () => {
    // The distinction the fix rests on: absent is not "not-computed". These rows were never stamped by the
    // server as unscorable, so nothing failed, and a retry or a notice here would be the page inventing a
    // problem. This is the case that was silently broken before.
    let calls = 0;
    h.transport = async () => {
      calls += 1;
      return page([fixtureJob(1), fixtureJob(2)], false, 2);
    };

    render(<JobsPage />);
    await settle();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await settle();

    expect(calls).toBe(1);
    expect(screen.queryByTestId("feed-degraded-scores")).toBeNull();
    expect(screen.getAllByTestId("job-card").length).toBe(2);
  }, 20000);
});

describe("a reader with no resume", () => {
  it("does not ask for the page a second time, because no retry can score it", async () => {
    // Owner-visible cost, measured live 15 Dec: the QA account has no resume, every row comes back not-computed,
    // and the automatic retry below turned that into a second full page-1 request on every single load. Every
    // reader is in this state before they upload a resume, so this is the most common new-reader load there is.
    h.candidateProfile = async () => null;
    let calls = 0;
    h.transport = async () => {
      calls += 1;
      return page([unscored(1), unscored(2)], false, 2);
    };

    render(<JobsPage />);
    // Nothing is known about the resume yet at first paint, and the page says nothing rather than guessing: no
    // page-level line while the presence read is in flight, so a resumeless reader never sees one appear and vanish.
    expect(screen.queryByTestId("feed-degraded-scores")).toBeNull();
    await settle();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await settle();

    // One request, no page-level line, and the cards themselves carry the message (owner, 16 Dec: the card
    // already says "Upload your resume to get the score", so an extra line above the list is not needed). The
    // suppression reads the same condition the card's resumeMissing prop reads, so the two cannot disagree.
    expect(calls).toBe(1);
    expect(screen.queryByTestId("feed-degraded-scores")).toBeNull();
    expect(screen.getAllByTestId("job-card").length).toBe(2);
    // Re-cut 29 Dec 2026 (owner: no upload line beside a preview score). The cards still carry the reader's state
    // themselves - the preview badge does that now - and still print no page-level line.
    expect(screen.getAllByTestId("card-score-preview").length).toBeGreaterThan(0);
    expect(screen.queryAllByTestId("card-resume-prompt")).toHaveLength(0);
  }, 20000);
});

describe("a reader whose resume did not parse", () => {
  it("is asked to fix the resume rather than to retry a page no retry can score", async () => {
    // His own account, 16 Dec: the onboarding profile's parse failed and no candidate profile exists behind it, so
    // resumeState is "unconfirmed" - a resume that exists but carries nothing a score can be built from. That is not
    // "no resume" (they uploaded one) and not scorable either, so it needs the same treatment as "none": the card
    // asks for the fix, and neither the line nor the retry tells them to try again for a number that cannot come.
    presenceHasUpload = true;
    h.candidateProfile = async () => null;
    let calls = 0;
    h.transport = async () => {
      calls += 1;
      return page([unscored(1), unscored(2)], false, 2);
    };

    render(<JobsPage />);
    await settle();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await settle();

    expect(calls).toBe(1);
    expect(screen.queryByTestId("feed-degraded-scores")).toBeNull();
    // Re-cut 29 Dec 2026: the card's own state is the preview badge; the sentence beside it is gone.
    expect(screen.getAllByTestId("card-score-preview").length).toBeGreaterThan(0);
    expect(screen.queryAllByTestId("card-resume-prompt")).toHaveLength(0);
  }, 20000);
});
