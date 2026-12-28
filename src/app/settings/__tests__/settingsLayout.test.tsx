// @vitest-environment jsdom
// Settings alignment with the owner's reference settings view (file-e12102f4.html, 5 Dec):
// 1180px wrap, big title-case header, avatar in the account card, full-width pill tab bar,
// 24px pane cards, boxed empty states. Structure only; no behavior changes.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";

let fakeDb = createFakeSupabase();
let user: { id: string; email: string } | null = null;

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    ...fakeDb.client,
    auth: {
      ...fakeDb.client.auth,
      getSession: async () => ({ data: { session: user ? { access_token: user.id, user } : null }, error: null }),
    },
  }),
}));
vi.mock("@/lib/ai/serviceHandler", () => ({ getSupabaseAdminClient: () => fakeDb.client }));
vi.mock("@/lib/auth/onboarding", () => ({
  markAccountOnboardingCompleted: vi.fn(async () => {}),
  checkAccountOnboardingCompleted: vi.fn(async () => true),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => undefined }));
vi.mock("@/lib/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/session")>("@/lib/auth/session");
  return { ...actual, getAuthUser: async () => user };
});
vi.mock("@/lib/billing/subscription", () => ({
  readUserSubscription: async () => ({ subscription: null, status: "ready" }),
  getUserSubscription: async () => null,
  cancelAutoRenewSubscription: vi.fn(),
}));
vi.mock("@/lib/resume/storage", () => ({ getCandidateProfile: async () => null, deleteCandidateProfile: vi.fn() }));
vi.mock("@/lib/tracker/storage", () => ({ getTrackedApplications: async () => [] }));
const router = vi.hoisted(() => ({ replace: () => {}, push: () => {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/settings",
}));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children?: any }) => children }));
vi.mock("@/components/shell/AppIconRail", () => ({ default: () => null }));
vi.mock("@/components/shell/AppTopBar", () => ({ default: () => null }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/PaywallModal", () => ({ default: () => null }));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("react-toastify", () => ({ toast: toastMock }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledClient: () => false }));

import SettingsPage from "@/app/settings/page";

beforeEach(() => {
  fakeDb = createFakeSupabase();
  user = { id: "u-layout", email: "someone@example.invalid" };
});
afterEach(() => cleanup());

describe("Settings layout matches the reference view", () => {
  it("1180px wrap, title-case header, avatar account card, pill tab bar with solid active tab", async () => {
    const { container } = render(<SettingsPage />);
    const h1 = await waitFor(() => screen.getByRole("heading", { level: 1, name: "Settings" }));
    expect(h1.className).toContain("clamp(28px,5vw,40px)");
    expect(container.querySelector(".max-w-\\[1180px\\]")).toBeTruthy();
    // Account card carries the email initial avatar (reference .acct .ava).
    expect(screen.getByText("S", { selector: "div[aria-hidden='true']" })).toBeTruthy();
    const tablist = screen.getByRole("tablist", { name: "Settings sections" });
    const tabs = Array.from(tablist.querySelectorAll("[role='tab']"));
    // Main, 27 Dec 2026: the Notifications tab was removed. It was empty, said there was nothing to manage, and the
    // page subtitle promised notifications that do not exist. The tab returns when there is a setting to put in it.
    expect(tabs.map((t) => t.textContent)).toEqual(["Profile & Preferences", "Billing & Plans", "Privacy & Data"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[0].className).toContain("bg-[#1C41BA]");
    expect(tabs[1].className).not.toContain("bg-[#1C41BA]");
  });

  it("panes are 24px cards; billing and privacy use the boxed reference patterns", async () => {
    render(<SettingsPage />);
    await waitFor(() => screen.getByRole("heading", { level: 1, name: "Settings" }));
    const prefsPane = screen.getByRole("heading", { name: "Target Job Preferences" }).closest("form")!;
    expect(prefsPane.className).toContain("rounded-[24px]");

    // The notifications pane is gone with its tab, so the boxed reference pattern is checked on billing instead.
    fireEvent.click(screen.getByRole("tab", { name: "Billing & Plans" }));
    expect(screen.queryByRole("tab", { name: "Notifications" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Privacy & Data" }));
    const exportRow = screen.getByText("Export All Account Data").closest("div")!.parentElement!;
    expect(exportRow.className).toContain("rounded-[18px]");
    const deleteRow = screen.getByText("Permanently deletes your account, authentication identity, saved resume facts, preferences, and application history.").closest("div")!.parentElement!;
    expect(deleteRow.className).toContain("bg-[#FFF7F8]");
  });
});
