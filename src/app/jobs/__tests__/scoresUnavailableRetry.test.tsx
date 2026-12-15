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

import JobsPage from "@/app/jobs/page";

const USER = { id: "fx-scores-user", email: "fixture@example.invalid" };
const PROFILE = { id: "fx-profile", skills: ["SQL"], preferredRoles: ["Analyst"], jobTitles: ["Analyst"], experienceLevel: "mid" };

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
    await settle();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await settle();

    // One request, and the list still says what is missing.
    expect(calls).toBe(1);
    expect(screen.getByTestId("feed-degraded-scores").textContent).toMatch(/without a match score/i);
    expect(screen.getAllByTestId("job-card").length).toBe(2);
  }, 20000);
});
