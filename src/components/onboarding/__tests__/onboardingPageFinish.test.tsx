// @vitest-environment jsdom
// Page-level finish contract (real /onboarding page, mocked auth/session/network):
// accepted first-run save -> marker + funnel + /jobs; rejection -> no marker/navigation + retry;
// edit mode -> no marker; safe explicit returnTo honored; double click -> one save request.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WORK_AUTH_OPTIONS } from "@/data/onboardingCategories";
import { hasFirstJobsMarker } from "../onboardingMarkers";

const ownedPlan = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/ownedPlan", () => ({ getOwnedPlan: ownedPlan }));

const USER_ID = "fixture-user-onboarding";
const router = { replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() };
let search = new URLSearchParams();
let completed = false;
const track = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => search }));
/**
 * The finish exit replaces the document (window.location.replace) instead of pushing a route. A soft navigation only
 * commits when the destination's RSC payload arrives, and on a stalled network it leaves the reader on this page with
 * the button already disabled - the live 18 Dec 2026 report. Mocked so the exit is observable.
 */
const hardNavigate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate: (url: string) => hardNavigate(url) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "fixture-token", user: { id: USER_ID } } } }) } }),
}));
vi.mock("@/lib/auth/onboarding", () => ({
  checkAccountOnboardingCompleted: async () => completed,
  markAccountOnboardingCompleted: vi.fn(async () => undefined),
}));
// A request of its own after the save; finishSyncWiring.test.tsx covers it. The counts here are of the preference save.
vi.mock("@/lib/onboarding/commitResumeFacts", () => ({ commitParsedResumeFacts: async () => true }));
vi.mock("@/lib/auth/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/session")>()),
  getAuthUser: async () => ({ id: USER_ID, email: "fixture@example.com" }),
  getUserPreferences: async () => ({
    roles: ["Backend Engineer"],
    employmentTypes: ["Full-time"],
    country: "India",
    countryCode: "IN",
    workAuth: WORK_AUTH_OPTIONS[0].label,
    remotePreference: "remote",
  }),
  saveUserPreferences: vi.fn(),
  signOutUser: vi.fn(),
}));
vi.mock("@/lib/analytics/funnel", async () => ({
  ...(await import("@/lib/analytics/__tests__/funnelMock")).funnelMock(),
  trackFunnelEvent: (...a: unknown[]) => track(...a),
}));
vi.mock("@/config/onboarding", () => ({ isOnboardingActive: () => true, isOnboardingStep2EnabledClient: () => false }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The marker failure has to leave two traces: the log line and the analytics event. Mocked here so a regression that
// drops the event is red instead of silently green (keeper's coverage note on #2621).
const ph = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: ph.capture }));

import OnboardingPage from "@/app/onboarding/page";
import { markAccountOnboardingCompleted } from "@/lib/auth/onboarding";
import { saveUserPreferences } from "@/lib/auth/session";

const saveOk = () =>
  new Response(JSON.stringify({ preferences: { roles: ["Backend Engineer"], onboardingCompleted: true } }), { status: 200 });

async function reachFinish() {
  render(<OnboardingPage />);
  fireEvent.click(await screen.findByTestId("btn-onboarding-step1-next"));
  return screen.findByTestId("btn-onboarding-finish");
}

beforeEach(() => {
  ownedPlan.mockReset();
  search = new URLSearchParams();
  completed = false;
  localStorage.clear();
  sessionStorage.clear();
  router.push.mockReset();
  hardNavigate.mockReset();
  router.replace.mockReset();
  router.prefetch.mockReset();
  track.mockReset();
  vi.mocked(markAccountOnboardingCompleted).mockClear();
  ph.capture.mockClear();
  vi.mocked(saveUserPreferences).mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Onboarding page finish", () => {
  it("warms the validated return route, not /jobs, when the reader arrived with a returnTo", async () => {
    search = new URLSearchParams("returnTo=/tracker");
    vi.stubGlobal("fetch", vi.fn(async () => saveOk()));
    render(<OnboardingPage />);
    await waitFor(() => expect(router.prefetch).toHaveBeenCalledWith("/tracker"), { timeout: 2000 });
    expect(router.prefetch).not.toHaveBeenCalledWith("/jobs");
    expect(hardNavigate).not.toHaveBeenCalled();
  });

  it("warms the route it will land on, and does not navigate there by itself", async () => {
    const fetchMock = vi.fn(async () => saveOk());
    vi.stubGlobal("fetch", fetchMock);
    render(<OnboardingPage />);
    await waitFor(() => expect(router.prefetch).toHaveBeenCalledWith("/jobs"), { timeout: 2000 });
    expect(hardNavigate).not.toHaveBeenCalled();
  });

  it("first run: accepted save publishes the marker, tracks completion and goes to /jobs", async () => {
    const fetchMock = vi.fn(async () => saveOk());
    vi.stubGlobal("fetch", fetchMock);
    fireEvent.click(await reachFinish());
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"), { timeout: 2000 });
    // The warm-up is present and is not a navigation: the finish path still writes its two records and lands on /jobs.
    expect(router.prefetch).toHaveBeenCalledWith("/jobs");
    expect(hasFirstJobsMarker(USER_ID)).toBe(true);
    expect(track).toHaveBeenCalledWith("onboarding_completed", { path: "/onboarding" });
  });

  it("finish reuses the save that started when step 2 opened: one request, and the navigation is not queued behind it", async () => {
    const fetchMock = vi.fn(async () => saveOk());
    vi.stubGlobal("fetch", fetchMock);
    const finish = await reachFinish();
    // Let the background save settle while the reader is still on the step, as they are in real use.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(finish);
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"), { timeout: 2000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("save rejection: no marker, no completion event, no navigation; error shown and retry works", async () => {
    // The save now starts when step 2 opens, so the click's attempt is the second one; both fail here so the
    // retry below is the third attempt and the only one that is accepted.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Invalid preferences" }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Invalid preferences" }), { status: 400 }))
      .mockResolvedValueOnce(saveOk());
    vi.stubGlobal("fetch", fetchMock);
    const finish = await reachFinish();
    fireEvent.click(finish);
    expect(await screen.findByText("Invalid preferences")).toBeTruthy();
    expect(hasFirstJobsMarker(USER_ID)).toBe(false);
    expect(track).not.toHaveBeenCalledWith("onboarding_completed", expect.anything());
    expect(hardNavigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("btn-onboarding-finish")); // retry
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"), { timeout: 2000 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(hasFirstJobsMarker(USER_ID)).toBe(true);
  });

  it("early save with no network: the answers are saved, the account is NOT marked onboarded until Finish", async () => {
    // The early save falls back to a client write when the request never reaches the server. That fallback used to
    // write the completion marker too, so a reader who abandoned step 2 while offline was marked onboarded without
    // ever pressing Finish. Completion is the reader's act: the fallback saves the answers and nothing else.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const finish = await reachFinish();
    // The background save ran and fell back.
    await waitFor(() => expect(vi.mocked(saveUserPreferences)).toHaveBeenCalled());
    expect(vi.mocked(markAccountOnboardingCompleted)).not.toHaveBeenCalled();

    // Finish is what marks the account onboarded, and it still does it with no network at all.
    vi.stubGlobal("fetch", vi.fn(async () => saveOk()));
    fireEvent.click(finish);
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"));
    expect(vi.mocked(markAccountOnboardingCompleted)).toHaveBeenCalledTimes(1);
  });

  it("edit mode: accepted save never publishes the first-run marker or completion event", async () => {
    search = new URLSearchParams("mode=edit");
    completed = true;
    vi.stubGlobal("fetch", vi.fn(async () => saveOk()));
    fireEvent.click(await reachFinish());
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"), { timeout: 2000 });
    expect(hasFirstJobsMarker(USER_ID)).toBe(false);
    expect(track).not.toHaveBeenCalledWith("onboarding_completed", expect.anything());
  });

  it("honors a safe explicit returnTo and normalizes the retired /dashboard to /jobs", async () => {
    search = new URLSearchParams("returnTo=/tracker");
    vi.stubGlobal("fetch", vi.fn(async () => saveOk()));
    fireEvent.click(await reachFinish());
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/tracker"), { timeout: 2000 });

    cleanup();
    router.push.mockReset();
  hardNavigate.mockReset();
    search = new URLSearchParams("returnTo=/dashboard");
    fireEvent.click(await reachFinish());
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"), { timeout: 2000 });
  });

  it("double click on finish sends exactly one save request", async () => {
    let release!: (r: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (release = r)));
    vi.stubGlobal("fetch", fetchMock);
    const finish = await reachFinish();
    fireEvent.click(finish);
    fireEvent.click(finish);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release(saveOk());
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"), { timeout: 2000 });
  });
});

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Onboarding finish does not wait on the completion marker", () => {
  it("sends the reader to the feed while the marker write is still in flight", async () => {
    const d = deferred();
    vi.mocked(markAccountOnboardingCompleted).mockImplementationOnce(() => d.promise as never);
    vi.stubGlobal("fetch", vi.fn(async () => saveOk()));
    const finish = await reachFinish();
    fireEvent.click(finish);

    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"));
    // the marker is still pending at this point, and it was still asked for
    expect(markAccountOnboardingCompleted).toHaveBeenCalledTimes(1);
    expect(markAccountOnboardingCompleted).toHaveBeenCalledWith(expect.anything(), USER_ID);
    d.resolve();
  });

  it("still writes the marker on the happy path", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => saveOk()));
    const finish = await reachFinish();
    fireEvent.click(finish);

    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"));
    await waitFor(() => expect(markAccountOnboardingCompleted).toHaveBeenCalledWith(expect.anything(), USER_ID));
  });

  it("does not strand the reader when the marker write fails, and still reports it", async () => {
    vi.mocked(markAccountOnboardingCompleted).mockImplementationOnce(async () => {
      throw new Error("marker write failed");
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => saveOk()));
    const finish = await reachFinish();
    fireEvent.click(finish);

    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"));
    await waitFor(() =>
      expect(errSpy).toHaveBeenCalledWith("[onboarding] completion marker failed after Finish", expect.anything())
    );
    // ...and the analytics event, which is the trace that survives in production.
    await waitFor(() => expect(ph.capture).toHaveBeenCalledWith("onboarding_completion_marker_failed"));
    errSpy.mockRestore();
  });
});

/**
 * Live walk, 18 Dec 2026, QA account at 390: "Continue to Jobs" replaced the page with "Saving your preferences" and
 * stayed there - 45 seconds, no navigation, no error, no console message, URL unchanged - while the answers had in fact
 * been saved (navigating to /jobs by hand showed them as three filter chips). The exit was a router.push, which on a
 * stalled network neither commits nor fails, and the button was already disabled by then. Two things now hold:
 * the exit replaces the document, and the wait for the save has a bound, so a stuck request ends in a message and a
 * retry instead of an inert screen.
 */
describe("Onboarding finish never leaves the reader on a dead screen", () => {
  it("leaves by replacing the document, not by a client-side route change", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => saveOk()));
    fireEvent.click(await reachFinish());
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"), { timeout: 2000 });
    expect(router.push).not.toHaveBeenCalled();
  });

  it("gives up on a save that never settles, and hands the reader a message and a live button", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // A save that never answers: the request is in flight for ever.
      vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
      render(<OnboardingPage />);
      await act(async () => {});
      fireEvent.click(screen.getByTestId("btn-onboarding-step1-next"));
      await act(async () => {});
      const finish = screen.getByTestId("btn-onboarding-finish");
      fireEvent.click(finish);
      expect(finish).toBeDisabled();
      await act(async () => {
        vi.advanceTimersByTime(9000);
      });
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("couldn't confirm your preferences were saved");
      expect(screen.getByTestId("btn-onboarding-finish")).toBeEnabled();
      expect(hardNavigate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Owner, 27 Dec 2026: "Matches setup pehele". A setup screen whose own `next` is the plans page is the last step
 * before payment, so Finish is the one request that also commits the completion marker - and the reader must not be
 * handed to the payment screen until the server has confirmed that write.
 */
describe("Onboarding finish on the way to payment", () => {
  const onTheWayToPayment = () => new URLSearchParams(`next=${encodeURIComponent("/pricing?next=/jobs")}`);

  function deferredResponse() {
    let resolve!: (r: Response) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<Response>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it("sends nothing before Finish, and asks the one request it makes to commit the completion marker", async () => {
    search = onTheWayToPayment();
    // Typed arguments, so the request body can be read off the call: an untyped mock records an empty tuple.
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => saveOk());
    vi.stubGlobal("fetch", fetchMock);
    const finish = await reachFinish();
    // The step-2 early save is what used to write the row before the reader pressed Finish. On this path the marker
    // is written by the Finish request itself, so a speculative save would either commit early or write a row the
    // reader never confirmed.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.mocked(saveUserPreferences)).not.toHaveBeenCalled();

    fireEvent.click(finish);
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/pricing?next=/jobs"), { timeout: 2000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.complete).toBe(true);
  });

  it("waits for the server's acknowledgement before it hands the reader to payment", async () => {
    search = onTheWayToPayment();
    const d = deferredResponse();
    vi.stubGlobal("fetch", vi.fn(() => d.promise));
    const finish = await reachFinish();
    fireEvent.click(finish);
    await act(async () => {
      await Promise.resolve();
    });
    expect(hardNavigate).not.toHaveBeenCalled();
    d.resolve(saveOk());
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/pricing?next=/jobs"), { timeout: 2000 });
  });

  it("a rejected save leaves the reader on setup with no navigation, and the retry is accepted", async () => {
    search = onTheWayToPayment();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Invalid preferences" }), { status: 400 }))
      .mockResolvedValueOnce(saveOk());
    vi.stubGlobal("fetch", fetchMock);
    fireEvent.click(await reachFinish());
    expect(await screen.findByText("Invalid preferences")).toBeTruthy();
    expect(hardNavigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("btn-onboarding-finish"));
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/pricing?next=/jobs"), { timeout: 2000 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a save that never reaches the server does not move the reader to payment either", async () => {
    // The local fallback is what the ordinary path uses when the network is gone. Before payment it must not: the
    // account would reach the plans page without the completion the plans page's own gate checks for.
    search = onTheWayToPayment();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    fireEvent.click(await reachFinish());
    expect(await screen.findByText(/couldn't confirm your preferences were saved/i)).toBeTruthy();
    expect(vi.mocked(saveUserPreferences)).not.toHaveBeenCalled();
    expect(hardNavigate).not.toHaveBeenCalled();
  });
});

it("a paidSetup=1 arrival with no owned plan is not a paid setup: no completion in the save, and the ordinary path", async () => {
  // The card exists because a client-supplied value was trusted once. The happy path is covered above; this is the
  // future edit that loosens `verified` to read the URL alone, which every other cell here would still pass. A reader
  // who owns nothing gets the ordinary visit: nothing is written when Next is pressed (that save belongs to the paid
  // path), the save that does happen carries complete:false, and the exit is the ordinary one.
  search.set("paidSetup", "1");
  ownedPlan.mockResolvedValue({ status: "none" });
  const save = vi.fn(async (_url: string, _init?: RequestInit) => saveOk());
  vi.stubGlobal("fetch", save);
  // The page makes other reads through fetch; only the preference save carries a body with `complete` in it.
  const preferenceSaves = () =>
    save.mock.calls.filter(([, init]) => typeof init?.body === "string" && (init.body as string).includes("complete"));
  render(<OnboardingPage />);
  const next = await screen.findByTestId("btn-onboarding-step1-next");
  fireEvent.click(next);
  const bodies = () => preferenceSaves().map(([, init]) => JSON.parse(String(init?.body)));
  // Whatever the ordinary path writes - and on this step it writes as soon as the resume step is reached - it never
  // carries the completion marker, because this reader has not paid.
  for (const body of bodies()) expect(body.complete).toBe(false);
  const finish = await screen.findByTestId("btn-onboarding-finish");
  fireEvent.click(finish);
  await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"), { timeout: 2000 });
  expect(bodies().length).toBeGreaterThan(0);
  for (const body of bodies()) expect(body.complete).toBe(false);
});

it("paid setup waits for a validated role save before opening the resume step", async () => {
  search.set("paidSetup", "1");
  ownedPlan.mockResolvedValue({ status: "owned", plan: "monthly" });
  const save = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 400 }))
    .mockResolvedValueOnce(saveOk());
  vi.stubGlobal("fetch", save);
  render(<OnboardingPage />);
  const next = await screen.findByTestId("btn-onboarding-step1-next");
  fireEvent.click(next);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Select your job roles"));
  fireEvent.change(await screen.findByLabelText("Search job roles"), { target: { value: "Backend Engineer" } });
  fireEvent.click(screen.getByText("Backend Engineer"));
  fireEvent.click(screen.getByText("Done"));
  fireEvent.click(next);
  await screen.findByText(/Couldn't save your preferences/);
  expect(screen.queryByTestId("btn-onboarding-finish")).toBeNull();
  expect(JSON.parse(save.mock.calls[0][1].body)).toMatchObject({
    roles: ["Backend Engineer"], employmentTypes: ["Full-time"], complete: true,
  });
  fireEvent.click(next);
  await screen.findByTestId("btn-onboarding-finish");
  expect(hardNavigate).not.toHaveBeenCalled();
});

it.each(["none", "error"])("ignores a forged paidSetup flag when plan lookup returns %s", async status => {
  search.set("paidSetup", "1");
  ownedPlan.mockResolvedValue({ status, plan: null });
  const save = vi.fn(async () => saveOk());
  vi.stubGlobal("fetch", save);
  render(<OnboardingPage />);
  const next = await screen.findByTestId("btn-onboarding-step1-next");
  expect(ownedPlan).toHaveBeenCalledWith("fixture-token");
  // The ordinary flow retains the reader's saved roles and does not mark
  // completion on Continue, even when the query string claims payment.
  fireEvent.click(next);
  await screen.findByTestId("btn-onboarding-finish");
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toMatchObject({
    roles: ["Backend Engineer"], complete: false,
  });
});
