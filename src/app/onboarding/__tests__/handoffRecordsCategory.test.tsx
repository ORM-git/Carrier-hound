// @vitest-environment jsdom
/**
 * Row 406 (26 Dec 2026): the category the feed opens on has one durable home, `cm_demo_category`, and one writer - the
 * demo's category step - which the signup funnel never reaches. Sign-in goes /pricing -> /onboarding -> /jobs, and by
 * then the account is completed, so the gate that sends an unpaid, not-onboarded reader to the step never fires. The
 * reader landed on Category All with nothing saying a choice was lost.
 *
 * These cells are page-level: the assertion is that the handoff records a category at all, from the reader's own role
 * when it implies one and from the product's default when it does not, and that it never overwrites a pick.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const getPrefs = vi.fn(async (): Promise<any> => null);

vi.mock("@/lib/auth/onboarding", () => ({
  checkAccountOnboardingCompleted: vi.fn(async () => false),
  markAccountOnboardingCompleted: vi.fn(async () => undefined),
  syncParsedResumeFactsAtCommit: vi.fn(async () => "updated"),
}));
vi.mock("@/lib/auth/session", () => ({
  getValidReturnUrl: (_value: string | null, fallback: string) => fallback,
  getAuthUser: vi.fn(async () => ({ id: "u-1", email: "u@example.invalid" })),
  getUserPreferences: () => getPrefs(),
  saveUserPreferences: vi.fn(async () => undefined),
  signOutUser: vi.fn(async () => undefined),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }),
}));
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => ({ get: () => null }),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/analytics/funnel", () => ({ trackFunnelEvent: vi.fn(), hasAnalyticsConsent: () => true }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/components/auth/AppLoadScreen", () => ({ default: () => <div /> }));
vi.mock("@/components/onboarding/OnboardingStep1", () => ({ default: () => <div /> }));
vi.mock("@/components/onboarding/OnboardingStep2", () => ({ default: () => <div /> }));
vi.mock("@/lib/resume/presence", async () => {
  const actual = await vi.importActual<any>("@/lib/resume/presence");
  return { ...actual, fetchOnboardingResumePresence: async () => null };
});
vi.mock("@/lib/resume/storage", async () => {
  const actual = await vi.importActual<any>("@/lib/resume/storage");
  return { ...actual, getCandidateProfile: async () => null };
});

import OnboardingPage from "@/app/onboarding/page";

const categoryCookie = () => {
  const m = document.cookie.match(/(?:^|;\s*)cm_demo_category=([^;]*)/);
  return m ? decodeURIComponent(m[1]) : null;
};

beforeEach(() => {
  document.cookie = "cm_demo_category=; Max-Age=0; path=/";
  getPrefs.mockReset();
});
afterEach(cleanup);

describe("row 406: the handoff records a category the feed can open on", () => {
  it("records the category the reader's own role implies", async () => {
    getPrefs.mockResolvedValue({ roles: ["Backend Engineer"] });
    render(<OnboardingPage />);
    await waitFor(() => expect(categoryCookie()).toBe("engineering"));
  });

  it("falls back to the product's stated default when the role implies nothing", async () => {
    getPrefs.mockResolvedValue({ roles: ["Chief of Staff"] });
    render(<OnboardingPage />);
    await waitFor(() => expect(categoryCookie()).toBe("engineering"));
  });

  it("never overwrites a category the reader picked on the step", async () => {
    document.cookie = "cm_demo_category=healthcare; path=/";
    getPrefs.mockResolvedValue({ roles: ["Backend Engineer"] });
    render(<OnboardingPage />);
    await new Promise((r) => setTimeout(r, 50));
    expect(categoryCookie()).toBe("healthcare");
  });
});
