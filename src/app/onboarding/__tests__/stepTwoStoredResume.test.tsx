// @vitest-environment jsdom
/**
 * Row 405 (26 Dec 2026): onboarding step 2 asked an account to upload a resume it already owned.
 *
 * The two resume stores were read only inside `if (isCompleted && !isEditMode)`, so the prefill was gated on a verdict
 * about a different question - should this reader be bounced to /jobs. An account that owns a parsed, confirmed resume
 * but does not read as completed therefore rendered the upload prompt. These cells are page-level on purpose: the
 * assertion is that the step the reader actually lands on carries the stored resume, not that a helper returns a value.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const routerReplace = vi.fn();
const presence = vi.fn(async () => null as any);
const candidate = vi.fn(async () => null as any);

vi.mock("@/lib/auth/onboarding", () => ({
  checkAccountOnboardingCompleted: vi.fn(async () => false),
  markAccountOnboardingCompleted: vi.fn(async () => undefined),
  syncParsedResumeFactsAtCommit: vi.fn(async () => "updated"),
}));
vi.mock("@/lib/auth/session", () => ({
  getValidReturnUrl: (_value: string | null, fallback: string) => fallback,
  getAuthUser: vi.fn(async () => ({ id: "u-1", email: "u@example.invalid" })),
  getUserPreferences: vi.fn(async () => null),
  saveUserPreferences: vi.fn(async () => undefined),
  signOutUser: vi.fn(async () => undefined),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }),
}));
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn() }),
  useSearchParams: () => ({ get: () => null }),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/analytics/funnel", () => ({ trackFunnelEvent: vi.fn(), hasAnalyticsConsent: () => true }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/components/auth/AppLoadScreen", () => ({ default: () => <div data-testid="load-screen" /> }));
vi.mock("@/components/onboarding/OnboardingStep1", () => ({
  default: ({ onNext }: { onNext: () => void }) => <button onClick={onNext}>step one next</button>,
}));
// The step under test: it renders the stored resume it was handed, which is what the reader sees instead of a prompt.
vi.mock("@/components/onboarding/OnboardingStep2", () => ({
  default: ({ initialResumeName }: { initialResumeName?: string | null }) => (
    <div data-testid="step-two">{initialResumeName ? `stored resume: ${initialResumeName}` : "upload a resume"}</div>
  ),
}));
vi.mock("@/lib/resume/presence", async () => {
  const actual = await vi.importActual<any>("@/lib/resume/presence");
  return { ...actual, fetchOnboardingResumePresence: () => presence() };
});
vi.mock("@/lib/resume/storage", async () => {
  const actual = await vi.importActual<any>("@/lib/resume/storage");
  return { ...actual, getCandidateProfile: () => candidate() };
});

import OnboardingPage from "@/app/onboarding/page";

const reachStepTwo = async () => {
  render(<OnboardingPage />);
  fireEvent.click(await screen.findByText("step one next"));
  return screen.findByTestId("step-two");
};

beforeEach(() => {
  routerReplace.mockClear();
  presence.mockReset();
  candidate.mockReset();
  localStorage.clear();
});
afterEach(cleanup);

describe("row 405: step 2 opens on the resume the account already has", () => {
  it("prefills a stored resume for an account that does not read as completed", async () => {
    // The row's shape: a confirmed candidate profile, a stored upload, and onboarding_completed_at still null.
    candidate.mockResolvedValue({ confirmedAt: "2026-12-24T00:00:00.000Z" });
    presence.mockResolvedValue({ hasUpload: true, storagePath: "resumes/u-1/cv.pdf", usable: true });
    const step = await reachStepTwo();
    await waitFor(() => expect(step.textContent).toContain("stored resume: cv.pdf"));
    expect(step.textContent).not.toContain("upload a resume");
    expect(routerReplace, "and the reader is not bounced out of the step").not.toHaveBeenCalled();
  });

  it("still asks for an upload when the account owns no resume", async () => {
    // The other half of the rule: the prefill must not invent a resume for a reader who has none.
    candidate.mockResolvedValue(null);
    presence.mockResolvedValue(null);
    const step = await reachStepTwo();
    await waitFor(() => expect(step.textContent).toContain("upload a resume"));
  });
});
