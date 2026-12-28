// @vitest-environment jsdom
/**
 * Checklist batch 1 (26 Dec 2026): an expired session on /onboarding left the load screen up for ever, with no redirect
 * and no error. Each way that the session read can end has to end the load screen too.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const auth = vi.hoisted(() => ({ read: (async () => null) as () => Promise<any> }));

vi.mock("@/lib/auth/onboarding", () => ({
  checkAccountOnboardingCompleted: vi.fn(async () => false),
  markAccountOnboardingCompleted: vi.fn(async () => undefined),
  syncParsedResumeFactsAtCommit: vi.fn(async () => "updated"),
}));
vi.mock("@/lib/auth/session", () => ({
  getValidReturnUrl: (value: string | null, fallback: string) => value || fallback,
  getAuthUser: () => auth.read(),
  getUserPreferences: async () => null,
  saveUserPreferences: vi.fn(async () => undefined),
  signOutUser: vi.fn(async () => undefined),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }),
}));
const leave = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate: leave }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams("next=/jobs"),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/analytics/funnel", () => ({ trackFunnelEvent: vi.fn(), hasAnalyticsConsent: () => true }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/components/auth/AppLoadScreen", () => ({ default: () => <div>loading screen</div> }));
vi.mock("@/components/onboarding/OnboardingStep1", () => ({ default: () => <div>step one</div> }));
vi.mock("@/components/onboarding/OnboardingStep2", () => ({ default: () => <div>step two</div> }));
vi.mock("@/lib/resume/presence", async () => {
  const actual = await vi.importActual<any>("@/lib/resume/presence");
  return { ...actual, fetchOnboardingResumePresence: async () => null };
});
vi.mock("@/lib/resume/storage", async () => {
  const actual = await vi.importActual<any>("@/lib/resume/storage");
  return { ...actual, getCandidateProfile: async () => null };
});

import OnboardingPage from "@/app/onboarding/page";

const SIGN_IN = "/login?returnTo=%2Fonboarding%3Fnext%3D%252Fjobs";
const wayOn = () => {
  expect(screen.getByRole("alert").textContent).toContain("We couldn't check your account");
  expect(screen.queryByText("loading screen")).toBeNull();
  fireEvent.click(screen.getByText("Sign in again"));
  expect(leave).toHaveBeenCalledWith(SIGN_IN);
};

beforeEach(() => { leave.mockReset(); window.sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("the account check on /onboarding always ends", () => {
  it("an expired session goes to the sign-in page in a new document", async () => {
    auth.read = async () => null;
    render(<OnboardingPage />);
    await waitFor(() => expect(leave).toHaveBeenCalledWith(SIGN_IN));
  });

  it("a second trip with no session is a loop, so it shows the way on and does not go again", async () => {
    auth.read = async () => null;
    render(<OnboardingPage />);
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
    cleanup();
    render(<OnboardingPage />);
    await screen.findByRole("alert");
    expect(leave).toHaveBeenCalledTimes(1);
    wayOn();
  });

  it("a read that throws shows the way on", async () => {
    auth.read = async () => { throw new Error("storage is blocked"); };
    render(<OnboardingPage />);
    await screen.findByRole("alert");
    wayOn();
  });

  it("a read that never answers shows the way on after 15 seconds", async () => {
    vi.useFakeTimers();
    auth.read = () => new Promise(() => {});
    render(<OnboardingPage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(14_000); });
    expect(screen.getByText("loading screen")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    wayOn();
  });

  it("a signed-in reader gets the first step, and the timer changes nothing after that", async () => {
    vi.useFakeTimers();
    window.sessionStorage.setItem("cm_onb_signin_sent", "1");
    auth.read = async () => ({ id: "u-1", email: "u@example.invalid" });
    render(<OnboardingPage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(screen.getByText("step one")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(leave).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem("cm_onb_signin_sent")).toBeNull();
  });
});
