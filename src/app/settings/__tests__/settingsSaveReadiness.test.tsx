// @vitest-environment jsdom
// QA, 12 Dec: a Save pressed before the saved row had loaded produced no request, no toast and no save - the
// work-auth gate returned early because nothing had loaded yet. The button now waits for the read, and a failed
// read turns saving off instead of leaving an empty form that would overwrite the real one.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";

let fakeDb = createFakeSupabase();
let prefsGate: { resolve: (v: any) => void; reject: (e: any) => void } = { resolve: () => {}, reject: () => {} };
let prefsPromise: Promise<any> = Promise.resolve(null);

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    ...fakeDb.client,
    auth: { ...fakeDb.client.auth, getSession: async () => ({ data: { session: null }, error: null }) },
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
  return {
    ...actual,
    getAuthUser: async () => ({ id: "u-save", email: "someone@example.invalid" }),
    getUserPreferences: () => prefsPromise,
  };
});
vi.mock("@/lib/billing/subscription", () => ({
  readUserSubscription: async () => ({ subscription: null, status: "ready" }),
  getUserSubscription: async () => null,
  cancelAutoRenewSubscription: vi.fn(),
}));
vi.mock("@/lib/resume/storage", () => ({ getCandidateProfile: async () => null, deleteCandidateProfile: vi.fn() }));
vi.mock("@/lib/tracker/storage", () => ({ getTrackedApplications: async () => [] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/settings" }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children?: any }) => children }));
vi.mock("@/components/shell/AppIconRail", () => ({ default: () => null }));
vi.mock("@/components/shell/AppTopBar", () => ({ default: () => null }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/PaywallModal", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledClient: () => false }));

import SettingsPage from "@/app/settings/page";

const savedRow = {
  roles: ["Full-Stack Developer"],
  categories: [],
  experienceLevel: "senior",
  employmentTypes: [],
  locations: [],
  remotePreference: "any",
  workAuth: "authorized",
  country: "India",
  countryCode: "IN",
  dailyDigestOptIn: false,
  onboardingCompleted: true,
  updatedAt: "2026-12-12T00:00:00.000Z",
};

beforeEach(() => {
  fakeDb = createFakeSupabase();
  prefsPromise = new Promise((resolve, reject) => {
    prefsGate = { resolve, reject };
  });
});
afterEach(() => cleanup());

describe("Settings: Save waits for the saved row", () => {
  it("is not clickable while the read is in flight, and says why", async () => {
    render(<SettingsPage />);
    const save = await screen.findByRole("button", { name: /Save Preferences/ });
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Loading your saved preferences...")).toBeTruthy();
  });

  it("becomes clickable once the row lands", async () => {
    render(<SettingsPage />);
    const save = await screen.findByRole("button", { name: /Save Preferences/ });
    prefsGate.resolve(savedRow);
    await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
    expect(screen.queryByText("Loading your saved preferences...")).toBeNull();
  });

  it("stays off and says so when the read fails, so defaults can never overwrite the real row", async () => {
    render(<SettingsPage />);
    const save = await screen.findByRole("button", { name: /Save Preferences/ });
    prefsGate.reject(new Error("network"));
    await waitFor(() => expect(screen.getByText(/could not load your saved preferences/)).toBeTruthy());
    expect(save.hasAttribute("disabled")).toBe(true);
  });
});
