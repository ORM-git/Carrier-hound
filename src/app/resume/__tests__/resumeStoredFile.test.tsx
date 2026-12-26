// @vitest-environment jsdom
// Owner report 11 Dec: the upload writes the file to the private resumes bucket before any profile row exists, and
// the page only ever read the row - so a resume that was uploaded but not confirmed was drawn as the empty
// "Add your resume" card. This proves the page says what actually happened. Remove the storedResumeFile branch in
// src/app/resume/page.tsx and the first test goes red.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  profile: null as any,
  storedFile: null as string | null,
  pro: { isPro: false, isDefinitive: true } as any,
  /** When true the onboarding presence read rejects outright: the other door to the same bucket is unavailable. */
  presenceRejects: false,
  /** When set, the presence read waits on this: the ordering a slow second read produces, held open on purpose. */
  presenceHold: null as null | { resolve: (v: any) => void },
}));

vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => h.profile,
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => h.storedFile,
}));
vi.mock("@/lib/resume/presence", () => ({
  fetchOnboardingResumePresence: async () => {
    if (h.presenceRejects) throw new Error("presence read unavailable");
    if (h.presenceHold) return new Promise((resolve) => { h.presenceHold!.resolve = resolve; });
    return { storagePath: null, usable: false };
  },
  presenceFromRows: () => ({ storagePath: null, usable: false }),
  onboardingResumeDecision: () => ({ openOn: "empty", uploads: false }),
}));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "resume-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => h.pro }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }) }));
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
  h.pro = { isPro: false, isDefinitive: true };
  h.presenceRejects = false;
  h.presenceHold = null;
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

  it("draws the stored-file state even when the onboarding presence read fails outright", async () => {
    // The read is fire-and-forget now (row 144 re-cut), so its failure must not reach the page: a reader whose other
    // door to the bucket is unreachable still has a file in storage, and the page still owes them Replace resume.
    h.storedFile = "resume-user/1733900000000_cv.pdf";
    h.presenceRejects = true;
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("resume-empty-state")).toBeTruthy());
    expect(screen.getByText("Your resume file is uploaded")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Replace resume" })).toBeTruthy();
  });

  it("a late onboarding answer cannot rename the file the reader has since picked", async () => {
    // The ordering the fire-and-forget read allows: the bucket answer lands after the reader chose a file. Their choice
    // wins - the late answer names a file that is no longer the one on the page, and showing it would be the same class
    // of wrong as the phantom profile this row exists to kill.
    h.storedFile = "resume-user/1733900000000_cv.pdf";
    h.presenceHold = { resolve: () => {} };
    render(<ResumePage />);
    await flush();
    await waitFor(() => expect(screen.getByTestId("resume-empty-state")).toBeTruthy());

    const input = screen.getByLabelText("Choose resume file") as HTMLInputElement;
    const picked = new File(["%PDF-1.4"], "newer_cv.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [picked] } });
    await flush();

    // Now the slow read answers, naming a different file in the bucket.
    await act(async () => { h.presenceHold!.resolve({ storagePath: "resume-user/onboarding/older_cv.pdf", usable: true }); await flush(); });

    // The page still describes the file the reader picked, not the bucket answer: the "read" heading and sentence are
    // the onboarding file's story, and they must not be applied over a newer pick.
    expect(screen.getByText("Your resume file is uploaded")).toBeTruthy();
    expect(screen.queryByText("Your resume is read")).toBeNull();
    expect(screen.getByTestId("resume-empty-state")).toBeTruthy();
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

  it("hands the header a definitive Free once the read answers", async () => {
    h.pro = { isPro: false, isDefinitive: true };
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("shell-plan").textContent).toBe("false"));
  });

  it("hands the header a definitive Pro once the read answers", async () => {
    h.pro = { isPro: true, isDefinitive: true };
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("shell-plan").textContent).toBe("true"));
  });
});
