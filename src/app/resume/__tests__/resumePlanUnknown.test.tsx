// @vitest-environment jsdom
// Owner report 14 Dec: with the billing read stalled, /resume sat in its skeleton for ever and its header painted
// "Free" with the upgrade promo. The plan no longer gates the resume, so the page draws its real content, and the
// shell gets no plan at all until the answer is definitive.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const state = { plan: async (): Promise<any> => ({ isPro: false, isDefinitive: false }) };

vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => null,
  deleteCandidateProfile: async () => {},
  saveCandidateProfileLocally: () => {},
  saveCandidateProfileToSupabase: async () => ({ ok: true }),
}));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "resume-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: () => state.plan() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/lib/resume/tailor", () => ({ downloadAtsResumeDocx: vi.fn(), downloadAtsResumeText: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children, isPro }: any) => (
    <div>
      <span data-testid="resume-shell-plan">{isPro === undefined ? "unknown" : String(isPro)}</span>
      {children}
    </div>
  ),
}));
vi.mock("@/components/resume/MobileResumeDesktopNotice", () => ({ default: () => null }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ResumePage from "@/app/resume/page";

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

describe("/resume with a billing read that never answers", () => {
  it("draws the resume instead of a skeleton that never fills", async () => {
    state.plan = () => new Promise(() => {});
    render(<ResumePage />);

    await waitFor(() => expect(screen.getByTestId("resume-empty-state")).toBeTruthy());
    expect(document.querySelectorAll(".animate-pulse").length).toBe(0);
  });

  it("hands the shell no plan while the answer is not definitive", async () => {
    state.plan = () => new Promise(() => {});
    render(<ResumePage />);

    await waitFor(() => expect(screen.getByTestId("resume-shell-plan")).toBeTruthy());
    expect(screen.getByTestId("resume-shell-plan").textContent).toBe("unknown");
  });

  it("still says Free once the answer is definitive", async () => {
    state.plan = async () => ({ isPro: false, isDefinitive: true });
    render(<ResumePage />);

    await waitFor(() => expect(screen.getByTestId("resume-shell-plan").textContent).toBe("false"));
  });
});
