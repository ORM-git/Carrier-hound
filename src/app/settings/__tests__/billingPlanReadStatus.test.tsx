// @vitest-environment jsdom
// Row 39: /settings must not render a plan it does not know. A paying user whose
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

async function openBillingTab() {
  render(<SettingsPage />);
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "Settings" }));
  fireEvent.click(screen.getByRole("tab", { name: "Billing & Plans" }));
}

beforeEach(() => {
  fakeDb = createFakeSupabase();
  user = { id: "u-row39", email: "payer@example.invalid" };
  billing.readUserSubscription.mockReset();
  billing.getUserSubscription.mockReset();
  billing.cancelAutoRenewSubscription.mockReset();
  // The pre-fix code path only. Keeps the old call site running so a red-before run
  // shows the real bug instead of crashing on an undefined promise.
  billing.getUserSubscription.mockResolvedValue(null);
});
afterEach(() => cleanup());

describe("Settings billing tab: a plan is only stated when the read answered", () => {
  // Row 91 (17 Dec) changed the CTA half of these two cases, deliberately. Hiding the control on an unknown plan left
  // this tab with no route to pricing at all, so a reader who wanted to pay was shown nothing while the read was slow.
  // The plan statement still may not be made, which is what row 39 was about; the CTA is now visible and disabled, so
  // it can neither claim a plan nor invite a second payment. Asserted on the disabled attribute and on a click that
  // does not navigate, so re-gating it on planKnown turns these red.
  it("a failed subscription read states no plan, and the upgrade CTA is present but inert", async () => {
    billing.readUserSubscription.mockResolvedValue({ subscription: null, status: "error" });
    // The old path: getUserSubscription() collapses a failure into null.
    billing.getUserSubscription.mockResolvedValue(null);
    const push = vi.fn();
    router.push = push;
    await openBillingTab();

    expect(screen.queryByText("Free Plan")).toBeNull();
    expect(screen.queryByText("Career Monke Free Tier")).toBeNull();
    expect(screen.getByText("Could not load your plan")).toBeTruthy();
    expect(screen.getByText("Plan unknown")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    const cta = screen.getByRole("button", { name: "Upgrade to Pro" }) as HTMLButtonElement;
    expect(cta.disabled).toBe(true);
    // Row 91's close condition: a click that does not navigate. Removing disabled={!planKnown} makes this red.
    fireEvent.click(cta);
    expect(push).not.toHaveBeenCalled();
  });

  it("a slow subscription read states no plan, and the upgrade CTA is present but inert", async () => {
    billing.readUserSubscription.mockReturnValue(new Promise(() => {}));
    billing.getUserSubscription.mockReturnValue(new Promise(() => {}));
    const push = vi.fn();
    router.push = push;
    await openBillingTab();

    expect(screen.queryByText("Free Plan")).toBeNull();
    expect(screen.queryByText("Career Monke Free Tier")).toBeNull();
    expect(screen.getByText("Checking your plan")).toBeTruthy();
    expect(screen.getByText("Checking plan")).toBeTruthy();
    const cta = screen.getByRole("button", { name: "Upgrade to Pro" }) as HTMLButtonElement;
    expect(cta.disabled).toBe(true);
    // Row 91's close condition: a click that does not navigate. Removing disabled={!planKnown} makes this red.
    fireEvent.click(cta);
    expect(push).not.toHaveBeenCalled();
  });

  it("the inert CTA becomes the real one when the read answers Free", async () => {
    // The same control, in the same place, before and after the read: that is what makes this a loading state rather
    // than a second surface. Disabled while the plan is unknown, enabled once it is known and not Pro.
    let answer: (value: any) => void = () => {};
    billing.readUserSubscription.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await openBillingTab();

    const before = screen.getByRole("button", { name: "Upgrade to Pro" }) as HTMLButtonElement;
    expect(before.disabled).toBe(true);

    answer({ subscription: null, status: "ready" });
    await waitFor(() => expect((screen.getByRole("button", { name: "Upgrade to Pro" }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText("Free Plan")).toBeTruthy();
  });

  it("a genuinely free account still shows the Free plan and the upgrade CTA", async () => {
    billing.readUserSubscription.mockResolvedValue({ subscription: null, status: "ready" });
    billing.getUserSubscription.mockResolvedValue(null);
    await openBillingTab();

    expect(await screen.findByText("Free Plan")).toBeTruthy();
    expect(screen.getByText("Career Monke Free Tier")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Upgrade to Pro" })).toBeTruthy();
  });

  it("a paying account shows Pro Active and no upgrade CTA", async () => {
    const proSubscription = {
      id: "s1",
      userId: "u-row39",
      provider: "razorpay",
      subscriptionId: "sub_test",
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 15 * 24 * 3600 * 1000).toISOString(),
      cancelAtPeriodEnd: false,
    };
    billing.readUserSubscription.mockResolvedValue({ subscription: proSubscription, status: "ready" });
    billing.getUserSubscription.mockResolvedValue(proSubscription);
    await openBillingTab();

    expect(await screen.findByText("Pro Active")).toBeTruthy();
    expect(screen.getByText("Career Monke Pro Plan")).toBeTruthy();
    expect(screen.queryByText("Upgrade to Pro")).toBeNull();
    expect(screen.queryByText("Free Plan")).toBeNull();
  });

  it("retrying after a failed read states the plan once the read answers", async () => {
    billing.readUserSubscription.mockResolvedValueOnce({ subscription: null, status: "error" });
    await openBillingTab();

    expect(screen.getByText("Could not load your plan")).toBeTruthy();
    billing.readUserSubscription.mockResolvedValueOnce({ subscription: null, status: "ready" });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Free Plan")).toBeTruthy();
    expect(screen.queryByText("Could not load your plan")).toBeNull();
  });
});
