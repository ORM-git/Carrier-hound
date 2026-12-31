// @vitest-environment jsdom
/**
 * Row 200 (20 Dec 2026): the commit-point sync of parsed resume facts is well covered as a function and uncovered as
 * a wiring. Deleting its call site from this page left all six cells in src/lib/auth/__tests__/parsedFactsAtCommit.test.ts
 * green, so a refactor that drops the call would restore row 181 silently, with CI green.
 *
 * These cells are page-level on purpose: they render /onboarding and drive it to Finish, so the assertion is that the
 * page calls the sync at the commit point - not that the module exports it. The steps themselves are stubbed; what is
 * under test is this page's own handler.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const sync = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }));
const hardNavigate = vi.fn();
const routerReplace = vi.fn();
const phCapture = vi.fn();

vi.mock("@/lib/auth/onboarding", () => ({
  checkAccountOnboardingCompleted: vi.fn(async () => false),
  markAccountOnboardingCompleted: vi.fn(async () => undefined),
}));
vi.mock("@/lib/auth/session", () => ({
  getValidReturnUrl: (_value: string | null, fallback: string) => fallback,
  getAuthUser: vi.fn(async () => ({ id: "u-1", email: "u@example.invalid" })),
  getUserPreferences: vi.fn(async () => null),
  saveUserPreferences: vi.fn(async () => undefined),
  signOutUser: vi.fn(async () => undefined),
  writePrefsCache: vi.fn(),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }),
}));
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate: (url: string) => hardNavigate(url) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn() }),
  useSearchParams: () => ({ get: () => null }),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
// hasAnalyticsConsent is part of the page's mount path now: without consent the arrival is held rather than sent.
// Consent is true here so this cell keeps testing what it was written for - the Finish sync - with the emit unchanged.
vi.mock("@/lib/analytics/funnel", () => ({ trackFunnelEvent: vi.fn(), hasAnalyticsConsent: () => true }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (event: string, props?: unknown) => phCapture(event, props) }));
vi.mock("@/components/auth/AppLoadScreen", () => ({ default: () => <div data-testid="load-screen" /> }));
vi.mock("@/components/onboarding/OnboardingStep1", () => ({
  default: ({ onNext }: { onNext: () => void }) => <button onClick={onNext}>step one next</button>,
}));
vi.mock("@/components/onboarding/OnboardingStep2", () => ({
  default: ({ onFinish }: { onFinish: () => void }) => <button onClick={onFinish}>finish onboarding</button>,
}));

import OnboardingPage from "@/app/onboarding/page";

const driveToFinish = async () => {
  render(<OnboardingPage />);
  fireEvent.click(await screen.findByText("step one next"));
  fireEvent.click(await screen.findByText("finish onboarding"));
};

beforeEach(() => {
  sync.mockClear();
  hardNavigate.mockClear();
  phCapture.mockClear();
  sync.mockImplementation(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (init?.method === "PATCH" ? sync(url, init) : new Response(JSON.stringify({ ok: true, preferences: { onboardingCompleted: true } }))));
  localStorage.clear();
});
afterEach(cleanup);

describe("row 200: the onboarding Finish actually syncs the parsed resume facts", () => {
  it("Finish calls the commit-point sync for this reader", async () => {
    await driveToFinish();
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    // The server does the write, for the session it reads itself; the page sends no profile data.
    expect(sync.mock.calls[0]).toEqual(["/api/onboarding/resume", { method: "PATCH", headers: { Authorization: "Bearer t" } }]);
  });

  it("a server that could not write is recorded, and the reader still moves on", async () => {
    sync.mockImplementation(async () => new Response("{}", { status: 500 }));
    await driveToFinish();
    await waitFor(() => expect(hardNavigate).toHaveBeenCalled());
    expect(phCapture).toHaveBeenCalledWith("onboarding_facts_sync_failed", undefined);
  });

  it("a sync that throws does not strand the reader: Finish still leaves the page", async () => {
    sync.mockImplementation(async () => {
      throw new Error("sync exploded");
    });
    await driveToFinish();
    await waitFor(() => expect(sync).toHaveBeenCalled());
    // The reader moves on, and the failure is recorded rather than swallowed.
    await waitFor(() => expect(hardNavigate).toHaveBeenCalled());
    expect(phCapture).toHaveBeenCalledWith("onboarding_facts_sync_failed", undefined);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
