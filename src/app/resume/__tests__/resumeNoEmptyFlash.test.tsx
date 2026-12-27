// @vitest-environment jsdom
// Row 199, 20 Dec 2026: /resume painted its empty state before the saved resume had loaded, so a reader who uploaded,
// confirmed and came back seconds later could see "Add your resume" - a save that succeeded reading as a save that
// vanished. The timed reproduction showed the write was never lost: the page outran its data.
//
// The path that raced is the re-read after a profile update: it ran with the page already out of its skeleton, so the
// empty state was on screen while the read was in flight. These cells hold the empty state out of that window.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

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

/** Flush one macrotask so the page's own promises settle. A single deterministic flush, not a poll. */
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

/**
 * The two orderings the state handoff has to get right, driven explicitly (25 Dec 2026).
 *
 * These cells used to poll with `waitFor` and they disagreed between machines: one box failed the in-flight cell,
 * another failed the release cell, on the same commit. A poll cannot tell a state that is late from one that never
 * arrives, so it cannot say which ordering broke. Each cell below flushes exactly once and asserts at that point.
 *
 * Ordering A - the profile-updated event arrives while the page is out of its skeleton: the handler sets the
 * in-flight flag itself, so the empty state is gone before the auth lookup resolves, let alone the read. If the flag
 * were set inside that lookup's continuation, the empty state would still be mounted at this assertion.
 *
 * Ordering B - the read is released with a confirmed profile: the card is on screen and the empty state is not.
 */
describe("a save that succeeded is never shown as a save that vanished", () => {
  it("the event takes the page out of the empty state before the read has started (ordering A)", async () => {
    render(<ResumePage />);
    await settle();
    // No resume yet: the empty state is the truth on the first paint.
    expect(screen.getByTestId("resume-empty-state")).toBeTruthy();

    h.hold = true;
    act(() => { window.dispatchEvent(new Event("careermonke_profile_updated")); });

    // No flush between the dispatch and this assertion on purpose: the handler is what has to clear the empty state.
    expect(screen.queryByTestId("resume-empty-state")).toBeNull();

    await settle();
    // The read is now in flight and still held: the page is in its skeleton, not back in "Add your resume".
    expect(h.release, "the held read is what makes this the in-flight ordering").not.toBeNull();
    expect(screen.queryByTestId("resume-empty-state")).toBeNull();
    act(() => { h.release?.(null); });
  });

  it("the release paints the confirmed card and no empty state (ordering B)", async () => {
    render(<ResumePage />);
    await settle();
    expect(screen.getByTestId("resume-empty-state")).toBeTruthy();

    h.hold = true;
    act(() => { window.dispatchEvent(new Event("careermonke_profile_updated")); });
    await settle();
    expect(h.release).not.toBeNull();

    act(() => { h.release?.({ ...CONFIRMED }); });
    await settle();

    expect(screen.queryByTestId("resume-empty-state")).toBeNull();
    expect(screen.getByTestId("resume-card")).toBeTruthy();
  });
});
