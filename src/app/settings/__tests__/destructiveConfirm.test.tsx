// @vitest-environment jsdom
// Row 249: the destructive controls confirm in the page, not through window.confirm. A paying user whose
// subscription read failed or is still in flight used to see "Free Plan" and an
// "Upgrade to Pro" button, which reads as a downgrade and invites a second payment.
// The plan block may only state a plan once the read has answered, and the upgrade
// CTA may only appear when that answer is genuinely "no subscription".
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";

let fakeDb = createFakeSupabase();
let user: { id: string; email: string } | null = null;

const billing = vi.hoisted(() => ({
  readUserSubscription: vi.fn(),
  getUserSubscription: vi.fn(),
  cancelAutoRenewSubscription: vi.fn(),
}));

vi.mock("@/lib/billing/subscription", () => billing);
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
const storage = vi.hoisted(() => ({ deleteCandidateProfile: vi.fn() }));
vi.mock("@/lib/resume/storage", () => ({ getCandidateProfile: async () => null, deleteCandidateProfile: storage.deleteCandidateProfile }));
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

async function openPrivacyTab() {
  render(<SettingsPage />);
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "Settings" }));
  fireEvent.click(screen.getByRole("tab", { name: "Privacy & Data" }));
}

beforeEach(() => {
  fakeDb = createFakeSupabase();
  user = { id: "u-row39", email: "payer@example.invalid" };
  billing.readUserSubscription.mockReset();
  billing.getUserSubscription.mockReset();
  billing.cancelAutoRenewSubscription.mockReset();
  storage.deleteCandidateProfile.mockReset();
  // The pre-fix code path only. Keeps the old call site running so a red-before run
  // shows the real bug instead of crashing on an undefined promise.
  billing.getUserSubscription.mockResolvedValue(null);
  billing.readUserSubscription.mockResolvedValue({ subscription: null, status: "ready" });
});
afterEach(() => cleanup());

const deleteCalls = () =>
  ((fetch as any).mock.calls as any[][]).filter((c) => String(c[0]).includes("/api/account/delete"));

describe("settings destructive controls confirm in the page (row 249)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, error: "refused" }), { status: 503 })));
  });

  it("Delete Account opens a dialog and deletes nothing until the reader confirms", async () => {
    await openPrivacyTab();

    fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("permanently delete your account");
    // The page reads /api/account/status on mount; what must not happen before the confirm is the deletion itself.
    expect(deleteCalls()).toHaveLength(0);

    fireEvent.click(screen.getByTestId("confirm-delete-account-confirm"));
    await waitFor(() => expect(deleteCalls()).toHaveLength(1));
    expect(deleteCalls()[0][1].method).toBe("POST");
  });

  it("cancelling the Delete Account dialog deletes nothing", async () => {
    await openPrivacyTab();

    fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deleteCalls()).toHaveLength(0);
  });

  it("Delete Resume opens its own dialog and only then deletes the resume facts", async () => {
    await openPrivacyTab();

    fireEvent.click(screen.getByRole("button", { name: "Delete Resume" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("permanently delete your resume facts");
    expect(storage.deleteCandidateProfile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("confirm-delete-resume-confirm"));
    await waitFor(() => expect(storage.deleteCandidateProfile).toHaveBeenCalledTimes(1));
  });
});
