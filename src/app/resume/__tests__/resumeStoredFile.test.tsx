// @vitest-environment jsdom
// Owner report 11 Dec: the upload writes the file to the private resumes bucket before any profile row exists, and
// the page only ever read the row - so a resume that was uploaded but not confirmed was drawn as the empty
// "Add your resume" card. This proves the page says what actually happened. Remove the storedResumeFile branch in
// src/app/resume/page.tsx and the first test goes red.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  profile: null as any,
  storedFile: null as string | null,
  pro: { isPro: false, isDefinitive: true } as any,
  replace: vi.fn(),
}));

vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => h.profile,
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => h.storedFile,
}));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "resume-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => h.pro }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: h.replace, push: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/lib/resume/tailor", () => ({ downloadAtsResumeDocx: vi.fn(), downloadAtsResumeText: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children, isPro }: any) => (
    <div>
      <span data-testid="shell-plan">{isPro === undefined ? "unknown" : String(isPro)}</span>
      {children}
    </div>
  ),
}));
vi.mock("@/components/resume/MobileResumeDesktopNotice", () => ({ default: () => null }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ResumePage from "@/app/resume/page";

const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

beforeEach(() => {
  localStorage.clear();
  h.profile = null;
  h.storedFile = null;
  // A Pro reader by default (29 Dec 2026): every cell in this file is about what the page draws, not about the plan,
  // and a definitive Free answer no longer draws the page at all - it goes to the pricing page, which the last cell
  // asserts. The two cells that are about the plan set their own answer.
  h.pro = { isPro: true, isDefinitive: true };
  h.replace.mockClear();
});
afterEach(() => cleanup());

describe("/resume when the file is stored but no profile row was confirmed", () => {
  it("does not claim there is no resume when a file is already in storage", async () => {
    h.storedFile = "resume-user/1733900000000_cv.pdf";
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("resume-empty-state")).toBeTruthy());
    expect(screen.queryByText("Add your resume")).toBeNull();
    expect(screen.getByText("Your resume file is uploaded")).toBeTruthy();
    // The two ways forward are unchanged: no new step, no redesign. The label moved, and this assertion used to pin the
    // old one: it said "Upload resume" for a reader whose file is already stored, which is the state this whole case is
    // about. The page stores one resume per account, so that press replaces the file - the heading above it already
    // says "Your resume file is uploaded", and the control now agrees (owner walk, 19 Dec).
    expect(screen.getByRole("button", { name: "Replace resume" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fill manually" })).toBeTruthy();
  });

  it("still says Add your resume when nothing is stored", async () => {
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("resume-empty-state")).toBeTruthy());
    expect(screen.getByText("Add your resume")).toBeTruthy();
    expect(screen.queryByText("Your resume file is uploaded")).toBeNull();
  });

  it("never lets a storage read failure look like a failed profile read", async () => {
    h.storedFile = null;
    const storage = await import("@/lib/resume/storage");
    const spy = vi.spyOn(storage, "getLatestResumeFile").mockRejectedValue(new Error("storage offline"));
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("resume-empty-state")).toBeTruthy());
    expect(screen.queryByTestId("resume-read-failed")).toBeNull();
    spy.mockRestore();
  });

  it("shows the confirmed card, not the uploaded-file notice, when a profile exists", async () => {
    h.profile = { name: "Confirmed User", confirmedAt: "2026-12-11T00:00:00.000Z", updatedAt: "2026-12-11T00:00:00.000Z", skills: [], experience: [], education: [], certifications: [] };
    h.storedFile = "resume-user/1733900000000_cv.pdf";
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("resume-card")).toBeTruthy());
    expect(screen.queryByText("Your resume file is uploaded")).toBeNull();
  });

  it("never hands the header a plan it has not read", async () => {
    h.pro = { isPro: false, isDefinitive: false };
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("shell-plan")).toBeTruthy());
    expect(screen.getByTestId("shell-plan").textContent).toBe("unknown");
  });

  // This cell used to assert that a definitive Free answer reached the header as "false". The resume page is Pro now
  // (owner, 29 Dec: "resume section ko lock kardo"), so a reader whose read came back Free never reaches the header at
  // all - the page hands them to pricing with /resume as the way back, and that is what this asserts instead.
  it("sends a definitive Free answer to the pricing page instead of the header", async () => {
    h.pro = { isPro: false, isDefinitive: true };
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/pricing?next=%2Fresume&from=resume"));
    expect(screen.queryByTestId("shell-plan")).toBeNull();
  });

  it("hands the header a definitive Pro once the read answers", async () => {
    h.pro = { isPro: true, isDefinitive: true };
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("shell-plan").textContent).toBe("true"));
  });
});
