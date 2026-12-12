// @vitest-environment jsdom
// Owner report 11 Dec: the header printed "free" and "Upgrade to Pro" on a plan the page had not read. Settings
// already tracked subscriptionRead ("loading" | "ready" | "error") and drew its own card from planKnown, but handed
// the shell a raw boolean, so the badge told a different story from the page. Undefined now means unknown.
// Pass isPro={isPro} straight to the shell again and the first test goes red.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";

const h = vi.hoisted(() => ({
  read: { subscription: null as any, status: "ready" as string },
}));

let fakeDb = createFakeSupabase();
const user = { id: "settings-user", email: "fixture@example.invalid" };

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    ...fakeDb.client,
    auth: {
      ...fakeDb.client.auth,
      getSession: async () => ({ data: { session: { access_token: user.id, user } }, error: null }),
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
  readUserSubscription: async () => h.read,
  getUserSubscription: async () => null,
  cancelAutoRenewSubscription: vi.fn(),
}));
vi.mock("@/lib/resume/storage", () => ({ getCandidateProfile: async () => null, deleteCandidateProfile: vi.fn() }));
vi.mock("@/lib/tracker/storage", () => ({ getTrackedApplications: async () => [] }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/settings",
}));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children, isPro }: any) => (
    <div>
      <span data-testid="shell-plan">{isPro === undefined ? "unknown" : String(isPro)}</span>
      {children}
    </div>
  ),
}));
vi.mock("@/components/shell/AppIconRail", () => ({ default: () => null }));
vi.mock("@/components/shell/AppTopBar", () => ({ default: () => null }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/PaywallModal", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import SettingsPage from "@/app/settings/page";

beforeEach(() => {
  fakeDb = createFakeSupabase();
  h.read = { subscription: null, status: "ready" };
});
afterEach(cleanup);

describe("/settings header and a plan it has not read", () => {
  it("hands the shell no plan while the subscription read is still pending", async () => {
    h.read = { subscription: null, status: "loading" };
    render(<SettingsPage />);

    await waitFor(() => expect(screen.getAllByTestId("shell-plan").length).toBeGreaterThan(0));
    const plans = screen.getAllByTestId("shell-plan").map((n) => n.textContent);
    expect(plans.every((p) => p === "unknown")).toBe(true);
  });

  it("hands the shell no plan when the subscription read errored", async () => {
    h.read = { subscription: null, status: "error" };
    render(<SettingsPage />);

    await waitFor(() => expect(screen.getAllByTestId("shell-plan").length).toBeGreaterThan(0));
    const plans = screen.getAllByTestId("shell-plan").map((n) => n.textContent);
    expect(plans.every((p) => p === "unknown")).toBe(true);
  });

  it("hands the shell a definitive Free once the read answers", async () => {
    h.read = { subscription: null, status: "ready" };
    render(<SettingsPage />);

    await waitFor(() => expect(screen.getAllByTestId("shell-plan").some((n) => n.textContent === "false")).toBe(true));
  });

  it("hands the shell a definitive Pro for an active subscription", async () => {
    h.read = {
      subscription: {
        status: "active",
        plan: "pro",
        planId: "pro",
        currentPeriodEnd: "2027-01-01T00:00:00.000Z",
        cancelAtPeriodEnd: false,
      } as any,
      status: "ready",
    };
    render(<SettingsPage />);

    await waitFor(() => expect(screen.getAllByTestId("shell-plan").some((n) => n.textContent === "true")).toBe(true));
  });
});
