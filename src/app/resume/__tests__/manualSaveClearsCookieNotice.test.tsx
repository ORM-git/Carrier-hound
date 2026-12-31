// @vitest-environment jsdom
// Live on 31 Dec 2026: on /resume/manual the cookie notice covered "Confirm & save", so a first form could not be saved
// and nothing said why. The notice stays as it is and the page leaves room for it, as the jobs list does.
// jsdom has no layout, so this cell can't measure the overlap. It pins what clears it: the notice's real height reaches
// the page, and the page ends with that much space below the button. The pixels were measured in Chromium (card body).
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => { const router = { push: vi.fn(), replace: vi.fn() }; return { useRouter: () => router, usePathname: () => "/resume/manual" }; });
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/lib/ai/groq", () => ({ getGroqApiKey: () => null, extractResumeFactsWithGroq: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "u" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("@/lib/resume/storage", () => ({ getCandidateProfile: async () => null, deleteCandidateProfile: vi.fn(), saveCandidateProfileLocally: vi.fn(), saveCandidateProfileToSupabase: vi.fn() }));

import CookieNotice from "@/components/CookieNotice";
import ManualResumePage from "../manual/page";

const noticeHeight = () => document.documentElement.style.getPropertyValue("--cm-cookie-notice-height");

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the save button on /resume/manual clears the cookie notice", () => {
  // The notice's height in Chromium: its text wraps on a phone.
  it.each([[390, 110], [1280, 69]])("at %i px the page ends above a notice that is %i px high", async (_width, height) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { height: this.id === "cm-cookie-notice" ? height : 0 } as DOMRect;
    });
    render(<><ManualResumePage /><CookieNotice /></>);
    const save = await screen.findByRole("button", { name: "Confirm & save" });
    expect(noticeHeight()).toBe(`${height}px`);

    const page = save.closest("main")!;
    // The space at the end of the page: its old 1.25rem plus the notice.
    expect(page.className.split(" ")).toContain("pb-[calc(1.25rem+var(--cm-cookie-notice-height,0px))]");
    // A button reached with the Tab key stops above the notice too.
    expect(page.className.split(" ")).toContain("[&_button]:scroll-mb-[var(--cm-cookie-notice-height,0px)]");

    fireEvent.click(screen.getByRole("button", { name: "Accept cookies and close notice" }));
    expect(noticeHeight()).toBe("0px");
  });
});
