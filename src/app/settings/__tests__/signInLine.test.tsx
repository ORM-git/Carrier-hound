// @vitest-environment jsdom
/**
 * The account line says what it shows.
 *
 * Live, 20 Dec 2026, build e4e215e25a0a, on a Free account and again on a Pro one: the line under the signed-in address
 * read "Last sign-in:" followed by "Email & password" - the method, not a time. A label that promises a value and
 * carries none reads as a page that failed to load something.
 *
 * With the session's stamp the line prints the date; without it the label says "Sign-in method:", which is what the
 * chip beside it is.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";

let fakeDb = createFakeSupabase();
let user: any = null;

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
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledClient: () => false }));

import SettingsPage from "@/app/settings/page";

beforeEach(() => {
  fakeDb = createFakeSupabase();
  user = { id: "u-signin", email: "someone@example.invalid" };
});
afterEach(() => cleanup());

describe("the signed-in account line", () => {
  it("prints the date when the session carries one", async () => {
    user = { id: "u-signin", email: "someone@example.invalid", last_sign_in_at: "2026-12-20T10:00:00.000Z" };
    render(<SettingsPage />);
    await waitFor(() => expect(screen.getByText(/someone@example\.invalid/)).toBeTruthy());
    expect(screen.getByText(/Last sign-in: 20 Dec 2026/)).toBeTruthy();
    expect(screen.queryByText("Sign-in method:")).toBeNull();
  });

  it("says Sign-in method instead of a Last sign-in label with no value", async () => {
    user = { id: "u-signin", email: "someone@example.invalid", last_sign_in_at: null };
    render(<SettingsPage />);
    await waitFor(() => expect(screen.getByText(/someone@example\.invalid/)).toBeTruthy());
    expect(screen.queryByText(/Last sign-in:/)).toBeNull();
    expect(screen.getByText("Sign-in method:")).toBeTruthy();
    // The method itself is still shown, which is what the chip beside the label has always been.
    expect(screen.getByText(/Email & password|Google OAuth/)).toBeTruthy();
  });
});
