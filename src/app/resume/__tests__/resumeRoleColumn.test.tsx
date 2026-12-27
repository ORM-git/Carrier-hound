// @vitest-environment jsdom
/**
 * The resume table's second column shows a role, never the summary.
 *
 * Live, 20 Dec 2026, build e4e215e25a0a: the column headed "Target Job Title" read "Backend engineer with four years
 * building Python services and data pipelines." - the resume's summary sentence, printed under a heading that promises
 * a title. There is no target-title field in the app (CandidateProfile: name, email, phone, location, headline,
 * summary, skills, experience, education, certifications), so the column reads the most recent role the resume states
 * and an em dash when it states none, under a heading that says what it is.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  profile: null as any,
  storedFile: null as string | null,
  pro: { isPro: true, isDefinitive: true } as any,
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
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/lib/resume/tailor", () => ({ downloadAtsResumeDocx: vi.fn(), downloadAtsResumeText: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: any) => <div>{children}</div>,
}));
vi.mock("@/components/resume/MobileResumeDesktopNotice", () => ({ default: () => null }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ResumePage from "@/app/resume/page";

const SUMMARY = "Backend engineer with four years building Python services and data pipelines.";

const flush = async (n = 12) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

function profile(experience: any[]) {
  return {
    name: "TEST CANDIDATE",
    email: "test.candidate@example.com",
    phone: "+91 90000 00000",
    location: "Pune, India",
    headline: SUMMARY,
    summary: SUMMARY,
    skills: ["Python", "SQL"],
    experience,
    education: [],
    certifications: [],
    confirmedAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  };
}

beforeEach(() => {
  localStorage.clear();
  h.storedFile = null;
  h.pro = { isPro: true, isDefinitive: true };
});
afterEach(() => cleanup());

describe("the resume table's role column", () => {
  it("shows the role the resume states, not its summary", async () => {
    h.profile = profile([{ role: "Software Engineer", company: "Example Corp", startDate: "2022", current: true, description: "" }]);
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("resume-card")).toBeTruthy());
    const headers = screen.getAllByRole("columnheader").map((th) => (th.textContent || "").trim());
    expect(headers).toContain("Current Role");
    expect(headers).not.toContain("Target Job Title");
    expect(screen.getByText("Software Engineer")).toBeTruthy();
    // The summary belongs in the summary, not in a cell that stands for a role.
    expect(screen.queryByText(SUMMARY)).toBeNull();
  });

  it("shows an em dash when the resume states no role", async () => {
    h.profile = profile([]);
    render(<ResumePage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("resume-card")).toBeTruthy());
    const headers = screen.getAllByRole("columnheader").map((th) => (th.textContent || "").trim());
    expect(headers).toContain("Current Role");
    expect(screen.queryByText(SUMMARY)).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });
});
