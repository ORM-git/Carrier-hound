// @vitest-environment jsdom
// The three plan states on /settings, in the Billing pane, with the expiry flag off and on.
//
// Flag off must be pixel-identical to today: never-subscribed and expired both read "Career Monke Free Tier"
// (an expired row arrives from readUserSubscription as status "canceled" when the flag is off). Flag on adds a
// fourth-looking state for expired only, and it must name the plan and the STORED end date, never a countdown.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";

const state = vi.hoisted(() => ({ subscription: null as any }));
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
  // main replaced getUserSubscription with readUserSubscription, which also reports whether the
  // read finished; these cases are all about a finished read, so status is "ready".
  readUserSubscription: async () => ({ subscription: state.subscription, status: "ready" }),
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
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledClient: () => false }));

const PAST = "2026-12-01T06:30:53.000Z";

/** The page reads the flag at module load, so each case imports it fresh with the flag already set. */
async function renderBilling(flagOn: boolean) {
  if (flagOn) process.env.NEXT_PUBLIC_PLAN_EXPIRY_VISIBLE = "true";
  else delete process.env.NEXT_PUBLIC_PLAN_EXPIRY_VISIBLE;
  vi.resetModules();
  const { default: SettingsPage } = await import("@/app/settings/page");
  render(<SettingsPage />);
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "Settings" }));
  fireEvent.click(screen.getByRole("tab", { name: "Billing & Plans" }));
  await waitFor(() => screen.getByRole("heading", { name: "Subscription & Billing" }));
}

const billingSubscription = (over: Record<string, any>) => ({
  id: "s-1",
  userId: "u-1",
  provider: "razorpay",
  planId: "monthly",
  // The subscription reader resolves the display name where the plan catalogue lives; settings only renders it.
  planName: "Monthly",
  currency: "INR",
  amount: 799,
  status: "active",
  currentPeriodStart: "2026-11-01T00:00:00.000Z",
  currentPeriodEnd: "2027-06-01T06:30:53.000Z",
  cancelAtPeriodEnd: false,
  ...over,
});

beforeEach(() => {
  fakeDb = createFakeSupabase();
  user = { id: "u-plan", email: "plan@example.invalid" };
  state.subscription = null;
});
afterEach(() => {
  cleanup();
  delete process.env.NEXT_PUBLIC_PLAN_EXPIRY_VISIBLE;
});

describe("settings billing pane: the three plan states", () => {
  it("never subscribed: Free Tier, no expired line, flag off and on", async () => {
    for (const flagOn of [false, true]) {
      state.subscription = null;
      await renderBilling(flagOn);
      expect(screen.getByText("Career Monke Free Tier")).toBeTruthy();
      expect(screen.queryByTestId("plan-expired-line")).toBeNull();
      expect(screen.getByText("Free Plan")).toBeTruthy();
      cleanup();
    }
  });

  it("active plan: Pro Plan and Pro Active, no expired line, flag off and on", async () => {
    for (const flagOn of [false, true]) {
      state.subscription = billingSubscription({});
      await renderBilling(flagOn);
      expect(screen.getByText("Career Monke Pro Plan")).toBeTruthy();
      expect(screen.getByText("Pro Active")).toBeTruthy();
      expect(screen.queryByTestId("plan-expired-line")).toBeNull();
      cleanup();
    }
  });

  it("expired plan, flag off: reads exactly like Free, as today", async () => {
    // With the flag off, the subscription reader reports the same row as "canceled".
    state.subscription = billingSubscription({ status: "canceled", currentPeriodEnd: PAST });
    await renderBilling(false);
    expect(screen.getByText("Career Monke Free Tier")).toBeTruthy();
    expect(screen.getByText("Free Plan")).toBeTruthy();
    expect(screen.queryByTestId("plan-expired-line")).toBeNull();
  });

  it("expired plan, flag on: names the plan and the stored end date, and does not say Pro", async () => {
    state.subscription = billingSubscription({ status: "expired", currentPeriodEnd: PAST });
    await renderBilling(true);
    const line = screen.getByTestId("plan-expired-line");
    expect(line.textContent).toBe("Expired: Monthly - ended 1 Dec 2026");
    expect(screen.getByText("Expired")).toBeTruthy();
    expect(screen.queryByText("Pro Active")).toBeNull();
    expect(screen.queryByText("Career Monke Free Tier")).toBeNull();
  });
});
