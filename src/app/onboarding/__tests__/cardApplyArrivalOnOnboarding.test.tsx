// @vitest-environment jsdom
/**
 * The setup screen reports a card-apply arrival (main, 28 Dec 2026).
 *
 * Setup comes before payment, so a blocked card Apply can land here rather than on the plans page - the middleware
 * diverts a setup-incomplete reader at the /pricing arrival. The card cannot know that, so the arrival says it: the
 * marker the card left survives the redirect inside `next`, and this cell pins that the arrival event carries it.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/onboarding", () => ({
  checkAccountOnboardingCompleted: vi.fn(async () => false),
  markAccountOnboardingCompleted: vi.fn(async () => undefined),
  syncParsedResumeFactsAtCommit: vi.fn(async () => "updated"),
}));
vi.mock("@/lib/auth/session", () => ({
  getValidReturnUrl: (_v: string | null, fallback: string) => fallback,
  getAuthUser: vi.fn(async () => ({ id: "u-1", email: "u@example.invalid" })),
  getUserPreferences: vi.fn(async () => null),
  saveUserPreferences: vi.fn(async () => undefined),
  signOutUser: vi.fn(async () => undefined),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }),
}));
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), useSearchParams: () => ({ get: () => null }) }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/analytics/funnel", () => ({ trackFunnelEvent: vi.fn(), hasAnalyticsConsent: () => true }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => capture(...a) }));
vi.mock("@/components/auth/AppLoadScreen", () => ({ default: () => <div /> }));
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

const started = () => capture.mock.calls.filter((c) => c[0] === "onboarding_started").map((c) => c[1]);

beforeEach(() => {
  capture.mockClear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ preferences: { roles: [] } }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("a card-apply arrival at setup", () => {
  it("reports the tap and the job from the chain the redirect left behind", async () => {
    const pricing = "/pricing?next=" + encodeURIComponent("/jobs?id=job-42") + "&from=card_apply";
    window.history.replaceState(null, "", "/onboarding?next=" + encodeURIComponent(pricing));
    render(<OnboardingPage />);
    await screen.findByText(/step one|step two/);

    const seen = started();
    expect(seen.length, "setup reported no arrival at all").toBeGreaterThan(0);
    expect(seen[0]).toMatchObject({ from: "card_apply", jobId: "job-42" });
  });

  it("carries no card-apply properties for a reader who did not come from a card", async () => {
    window.history.replaceState(null, "", "/onboarding?next=%2Fjobs");
    render(<OnboardingPage />);
    await screen.findByText(/step one|step two/);

    const seen = started();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBeUndefined();
  });
});
