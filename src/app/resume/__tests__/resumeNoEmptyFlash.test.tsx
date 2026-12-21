// @vitest-environment jsdom
// Row 199, 20 Dec 2026: /resume painted its empty state before the saved resume had loaded, so a reader who uploaded,
// confirmed and came back seconds later could see "Add your resume" - a save that succeeded reading as a save that
// vanished. The timed reproduction showed the write was never lost: the page outran its data.
//
// The path that raced is the re-read after a profile update: it ran with the page already out of its skeleton, so the
// empty state was on screen while the read was in flight. These cells hold the empty state out of that window.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  profile: null as any,
  hold: false,
  release: null as null | ((value: any) => void),
}));

vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => {
    if (h.hold) {
      h.hold = false;
      return await new Promise((resolve) => { h.release = resolve; });
    }
    return h.profile;
  },
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => null,
}));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "resume-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/lib/resume/tailor", () => ({ downloadAtsResumeDocx: vi.fn(), downloadAtsResumeText: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/components/resume/MobileResumeDesktopNotice", () => ({ default: () => null }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ResumePage from "@/app/resume/page";

const CONFIRMED = {
  name: "TEST CANDIDATE",
  email: "test.candidate@example.com",
  phone: "",
  headline: "Backend Engineer",
  summary: "Backend engineer with four years building Python services.",
  skills: ["Python"],
  experience: [],
  education: [],
  certifications: [],
  confirmedAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
};

beforeEach(() => {
  localStorage.clear();
  h.profile = null;
  h.hold = false;
  h.release = null;
});
afterEach(() => cleanup());

const confirmAndReread = async () => {
  h.hold = true;
  act(() => { window.dispatchEvent(new Event("careermonke_profile_updated")); });
  // The re-read is now in flight, held open by the fixture.
  await waitFor(() => expect(h.release).not.toBeNull());
};

describe("a save that succeeded is never shown as a save that vanished", () => {
  it("does not paint the empty state while a re-read after a profile update is in flight", async () => {
    render(<ResumePage />);
    // No resume yet: the empty state is the truth on the first paint.
    await waitFor(() => expect(screen.getByTestId("resume-empty-state")).toBeTruthy());

    await confirmAndReread();

    // While that read is in flight the page is in its skeleton, not in "Add your resume".
    await waitFor(() => expect(screen.queryByTestId("resume-empty-state")).toBeNull());
    act(() => { h.release?.(null); });
  });

  it("shows the confirmed resume once the re-read lands", async () => {
    render(<ResumePage />);
    await waitFor(() => expect(screen.getByTestId("resume-empty-state")).toBeTruthy());

    await confirmAndReread();

    act(() => { h.release?.({ ...CONFIRMED }); });
    await waitFor(() => expect(screen.queryByTestId("resume-empty-state")).toBeNull());
    expect(screen.getByTestId("resume-card")).toBeTruthy();
  });
});
