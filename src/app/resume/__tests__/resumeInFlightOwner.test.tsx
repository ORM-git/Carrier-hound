// @vitest-environment jsdom
// 25 Dec 2026. `loading` is the skeleton, and the skeleton has to belong to the NEWEST read. Two reads overlap on the
// confirm path: ResumeUploadAndConfirm saves locally and then calls saveConfirmedCandidateProfile, which saves locally
// again (storage.ts:306), so `careermonke_profile_updated` arrives twice and each one starts a read. Before this, the
// first read's `finally` cleared `loading` while the second was still running, so the page left its skeleton and painted
// "Add your resume" over a read that had not answered yet - the row-199 flash arriving through a door the first fix
// did not close.
//
// The other cell covers the other way the skeleton outlives its read: a rejecting auth lookup. Nothing else clears the
// flag on that path, so without the catch the page stays in its skeleton for ever.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  calls: 0,
  releases: [] as Array<(value: any) => void>,
  auth: "ok" as "ok" | "reject",
  // A STABLE router, unlike the other cells in this folder: a fresh object per render re-runs the mount effect on every
  // render, which hides what a second read does and papers over a missing catch further down. next/navigation returns
  // the same object in the app, so this is the fixture that matches the page.
  router: { replace: () => {}, push: () => {}, prefetch: () => {} },
}));

vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => {
    h.calls += 1;
    // The mount read answers at once; every later read is held so the two can be released one at a time.
    if (h.calls === 1) return null;
    return await new Promise((resolve) => { h.releases.push(resolve); });
  },
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => null,
}));
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => {
    if (h.auth === "reject") throw new Error("auth lookup failed");
    return { id: "resume-user", email: "fixture@example.invalid" };
  },
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("next/navigation", () => ({ useRouter: () => h.router }));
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

beforeEach(() => { localStorage.clear(); h.calls = 0; h.releases = []; h.auth = "ok"; });
afterEach(() => cleanup());
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe("the skeleton belongs to the newest read", () => {
  it("an older read finishing does not paint the empty state over a newer one still in flight", async () => {
    render(<ResumePage />);
    await settle();
    expect(screen.getByTestId("resume-empty-state")).toBeTruthy();

    // Two profile updates in a row, which is what one confirm does: the local save, then the save inside
    // saveConfirmedCandidateProfile. Each starts its own read.
    act(() => { window.dispatchEvent(new Event("careermonke_profile_updated")); });
    await settle();
    act(() => { window.dispatchEvent(new Event("careermonke_profile_updated")); });
    await settle();
    expect(h.releases.length, "both reads are in flight").toBe(2);

    // Release the OLDER read only. The newer one is still reading, so the page must still be in its skeleton: the empty
    // state here is the flash, and it is what the older read's finally used to paint.
    act(() => { h.releases[0]?.(null); });
    await settle();
    expect(screen.queryByTestId("resume-empty-state"), "the superseded read must not end the skeleton").toBeNull();

    // The newest read lands, and it is the one the page shows.
    act(() => { h.releases[1]?.(CONFIRMED); });
    await settle();
    expect(screen.queryByTestId("resume-empty-state")).toBeNull();
    expect(screen.getByTestId("resume-card")).toBeTruthy();
  });

  it("a rejecting auth lookup on mount takes the page out of its skeleton", async () => {
    h.auth = "reject";
    render(<ResumePage />);
    await settle();
    // No read starts on this path, so nothing else can clear the flag: only the lookup's own catch ends the skeleton.
    expect(screen.queryByTestId("resume-empty-state"), "the skeleton came down rather than hanging").toBeTruthy();
  });

  it("a rejecting auth lookup on the update path takes the page out of its skeleton", async () => {
    render(<ResumePage />);
    await settle();
    expect(screen.getByTestId("resume-empty-state")).toBeTruthy();

    h.auth = "reject";
    act(() => { window.dispatchEvent(new Event("careermonke_profile_updated")); });
    await settle();
    // The handler set the flag synchronously, so only its catch can clear it.
    expect(screen.queryByTestId("resume-empty-state"), "the skeleton came down rather than hanging").toBeTruthy();
    expect(h.releases.length, "no read started, so there is nothing to release").toBe(0);
  });
});
