// @vitest-environment jsdom
/**
 * The resume row's "..." menu is drawn outside the row, not clipped by it.
 *
 * Live, careermonke.com, 22 Dec 2026: the row sits in an `overflow-x-auto` wrapper inside an `overflow-hidden` card,
 * and `overflow-x: auto` computes `overflow-y` to auto as well. The menu is 199px tall, the wrapper's visible box
 * ended 23px below the menu's top edge, and the wrapper's scrollHeight was 305 against a clientHeight of 129 - the
 * menu was cut off by the row and left a thin vertical scrollbar at the row's right edge. This cell fails if the menu
 * goes back inside the card.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/components/resume/MobileResumeDesktopNotice", () => ({ default: () => null }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ResumePage from "@/app/resume/page";

const flush = async (n = 12) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

beforeEach(() => {
  localStorage.clear();
  h.storedFile = null;
  h.pro = { isPro: true, isDefinitive: true };
  h.profile = {
    name: "TEST CANDIDATE",
    email: "test.candidate@example.com",
    phone: "+91 90000 00000",
    location: "Pune, India",
    headline: "Backend engineer",
    summary: "Backend engineer",
    skills: ["Python"],
    experience: [{ role: "Software Engineer", company: "Example Corp", startDate: "2022", current: true, description: "" }],
    education: [],
    certifications: [],
    confirmedAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  };
});
afterEach(() => cleanup());

describe("the resume row menu", () => {
  it("opens outside the card that would clip it", async () => {
    render(<ResumePage />);
    await flush();
    await waitFor(() => expect(screen.getByTestId("resume-card")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "More options" }));

    const menu = await screen.findByTestId("resume-actions-menu");
    // The card clips its contents (overflow-hidden) and the wrapper beside it scrolls on both axes, so a menu inside
    // the card is a menu the reader cannot see all of.
    expect(menu.closest('[data-testid="resume-card"]')).toBeNull();
    expect(menu.parentElement).toBe(document.body);
    // Its own look is untouched: the same width and the same ring.
    expect(menu.className).toContain("w-48");
    expect(menu.className).toContain("ring-1");
    expect(menu.getAttribute("role")).toBe("menu");
  });

  it("still closes when the reader clicks outside it", async () => {
    render(<ResumePage />);
    await flush();
    await waitFor(() => expect(screen.getByTestId("resume-card")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    await screen.findByTestId("resume-actions-menu");

    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByTestId("resume-actions-menu")).toBeNull());
  });
});
