// @vitest-environment jsdom
// A failed profile read is not an empty resume. On the old page the catch set candidate to null with no error flag, so
// the "Add your resume / Upload resume" empty state rendered for a user who has one, and uploading there replaces a
// good profile. The empty state now renders only after a read that succeeded.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const state = { read: async (): Promise<any> => null };

vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: () => state.read(),
  deleteCandidateProfile: async () => {},
  saveCandidateProfileLocally: () => {},
  saveCandidateProfileToSupabase: async () => ({ ok: true }),
}));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "resume-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/lib/resume/tailor", () => ({ downloadAtsResumeDocx: vi.fn(), downloadAtsResumeText: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/components/resume/MobileResumeDesktopNotice", () => ({ default: () => null }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ResumePage from "@/app/resume/page";

const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => cleanup());

describe("/resume with a read that failed", () => {
  it("does not offer the upload empty state over a profile it could not read", async () => {
    state.read = async () => {
      throw new Error("network down");
    };
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("resume-read-failed")).toBeTruthy());
    expect(screen.queryByTestId("resume-empty-state")).toBeNull();
    expect(screen.getByTestId("resume-read-retry")).toBeTruthy();
  });

  it("still shows the empty state when the read succeeded and there is no resume", async () => {
    state.read = async () => null;
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("resume-empty-state")).toBeTruthy());
    expect(screen.queryByTestId("resume-read-failed")).toBeNull();
  });
});
