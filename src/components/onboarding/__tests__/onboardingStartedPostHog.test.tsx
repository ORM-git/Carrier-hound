// @vitest-environment jsdom
// Owner, 16 Dec: the onboarding step *start* only ever reached the internal Supabase funnel, never PostHog.
// These pin that a real onboarding mount captures onboarding_started in PostHog too, that it fires once,
// and that an edit pass still records neither event (editing saved preferences is not a new start).
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { WORK_AUTH_OPTIONS } from "@/data/onboardingCategories";

const ph = vi.hoisted(() => ({ capture: vi.fn() }));
const funnel = vi.hoisted(() => ({ track: vi.fn() }));
let search = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => search,
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: "fixture-token" } } }) },
  }),
}));
vi.mock("@/lib/auth/onboarding", () => ({
  checkAccountOnboardingCompleted: async () => false,
  markAccountOnboardingCompleted: vi.fn(async () => undefined),
}));
vi.mock("@/lib/auth/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/session")>()),
  getAuthUser: async () => ({ id: "fixture-user", email: "fixture@example.com" }),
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
vi.mock("@/lib/analytics/posthog", async (orig) => ({
  ...(await orig<typeof import("@/lib/analytics/posthog")>()),
  phCapture: ph.capture,
}));
vi.mock("@/lib/analytics/funnel", async () => ({
  ...(await import("@/lib/analytics/__tests__/funnelMock")).funnelMock(),
  trackFunnelEvent: (...args: unknown[]) => funnel.track(...args),
}));
vi.mock("@/config/onboarding", () => ({
  isOnboardingActive: () => true,
  isOnboardingStep2EnabledClient: () => false,
}));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import OnboardingPage from "@/app/onboarding/page";

beforeEach(() => {
  search = new URLSearchParams();
  localStorage.clear();
  sessionStorage.clear();
  ph.capture.mockReset();
  funnel.track.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const startedCalls = () => ph.capture.mock.calls.filter((call) => call[0] === "onboarding_started");

describe("onboarding_started reaches PostHog as well as the internal funnel", () => {
  it("captures onboarding_started once on a real onboarding mount and keeps the funnel event", async () => {
    render(<OnboardingPage />);
    await screen.findByTestId("btn-onboarding-step1-next");
    await waitFor(() => expect(startedCalls()).toHaveLength(1));
    expect(funnel.track).toHaveBeenCalledWith("onboarding_started", { path: "/onboarding" });
  });

  it("edit mode records neither the PostHog event nor the funnel event", async () => {
    search = new URLSearchParams("mode=edit");
    render(<OnboardingPage />);
    await screen.findByTestId("btn-onboarding-step1-next");
    expect(startedCalls()).toHaveLength(0);
    expect(funnel.track).not.toHaveBeenCalledWith("onboarding_started", expect.anything());
  });
});
