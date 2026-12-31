// @vitest-environment jsdom
// The only screen that cancels a mandate must state the price and the period of THAT mandate. A wheel buyer pays ₹479
// every 30 days and was told "₹799/month", because the line was read from the plan code and not from the row.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";

let fakeDb = createFakeSupabase();
let user: { id: string; email: string } | null = null;

const billing = vi.hoisted(() => ({
  readUserSubscription: vi.fn(),
  getUserSubscription: vi.fn(async () => null),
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
  user = { id: "u-renewal", email: "payer@example.invalid" };
  billing.readUserSubscription.mockReset();
  billing.cancelAutoRenewSubscription.mockReset();
});
afterEach(() => cleanup());

const mandate = (over: Record<string, unknown>) => ({
  subscription: {
    id: "row-1",
    userId: "u-renewal",
    provider: "razorpay",
    subscriptionId: "sub_test",
    currency: "INR",
    status: "active",
    currentPeriodStart: "2026-12-30T00:00:00.000Z",
    currentPeriodEnd: "2030-01-29T00:00:00.000Z",
    cancelAtPeriodEnd: false,
    ...over,
  },
  status: "ready",
});

async function renewalBlock(over: Record<string, unknown>) {
  billing.readUserSubscription.mockResolvedValue(mandate(over));
  await openBillingTab();
  const cancel = await screen.findByRole("button", { name: "Cancel Auto-Renewal" });
  return (cancel.parentElement?.textContent || "").replace(/\s+/g, " ");
}

describe("Settings states the renewal the reader agreed to", () => {
  it.each([
    ["weekly", 299, "(₹299 every 7 days)", "Renews every 7 days for up to 52 cycles", "₹499"],
    ["monthly", 479, "(₹479 every 30 days)", "Renews every 30 days for up to 12 cycles", "₹799"],
    ["quarterly", 1079, "(₹1,079 every 90 days)", "Renews every 90 days for up to 4 cycles", "₹1,799"],
  ])("wheel buyer, %s at %i", async (planId, amount, price, cadence, listPrice) => {
    const text = await renewalBlock({ planId, amount });
    expect(text).toContain(price);
    expect(text).toContain(cadence);
    expect(text).not.toContain(listPrice);
  });

  it.each([
    ["weekly", 499, "(₹499 every week)", "Renews every week for up to 52 cycles"],
    ["monthly", 799, "(₹799 every month)", "Renews every month for up to 12 cycles"],
    ["quarterly", 1799, "(₹1,799 every 3 months)", "Renews every 3 months for up to 4 cycles"],
  ])("full price buyer, %s at %i", async (planId, amount, price, cadence) => {
    const text = await renewalBlock({ planId, amount });
    expect(text).toContain(price);
    expect(text).toContain(cadence);
  });

  it("an older mandate keeps the price it agreed to", async () => {
    const text = await renewalBlock({ planId: "monthly", amount: 692 });
    expect(text).toContain("(₹692 every month)");
    expect(text).not.toContain("₹799");
  });

  it("a row with no rupee amount states no price, and cancel stays", async () => {
    const text = await renewalBlock({ planId: "monthly", currency: "USD", amount: undefined });
    expect(text).toContain("Auto-renews on:");
    expect(text).not.toContain("₹");
  });
});
