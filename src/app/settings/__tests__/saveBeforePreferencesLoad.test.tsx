// @vitest-environment jsdom
/**
 * Settings: a Save must not be silently dropped while the saved preferences are still being read (#1923).
 *
 * The bug on main at ae717dda: the auth read resolved and cleared the loading state immediately, so the form went live
 * while getUserPreferences was still in flight. In that window workAuth is "", the work-auth gate in
 * handleSavePreferences returns early, and the click produced no request, no toast and no error - the user believed
 * their preferences were saved and nothing was written. A rejected preferences read left the form in that state
 * permanently, because nothing caught it.
 *
 * These cases pin both halves: a save before the read resolves is refused visibly and sends nothing, and a rejected
 * read surfaces something the user can see and retry.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";

const fakeDb = createFakeSupabase();
const user = { id: "user-1923", email: "save@example.com" };

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const reads: Deferred<any>[] = [];
const getPreferences = vi.fn(() => {
  const d = deferred<any>();
  reads.push(d);
  return d.promise;
});
const savePreferences = vi.fn(async () => {});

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
  return {
    ...actual,
    getAuthUser: async () => user,
    getUserPreferences: (...args: any[]) => (getPreferences as any)(...args),
    saveUserPreferences: (...args: any[]) => (savePreferences as any)(...args),
  };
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

const AUTHORIZED = "I am authorized to work without sponsorship.";

async function renderSettings() {
  render(<SettingsPage />);
  await waitFor(() => expect(screen.getByText("Target Job Preferences")).toBeTruthy());
}

const saveButton = () => screen.getByRole("button", { name: /save preferences|loading preferences|saving/i });

beforeEach(() => {
  reads.length = 0;
  getPreferences.mockClear();
  savePreferences.mockClear();
  toastMock.error.mockClear();
  toastMock.success.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("settings: saving while the saved preferences are still loading", () => {
  it("refuses the save out loud and sends nothing", async () => {
    await renderSettings();

    // The read has not resolved: the button says so and is disabled.
    expect(saveButton().textContent).toMatch(/loading preferences/i);
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);

    // Submitting anyway (Enter in a field, a stray form submit) must be refused with something visible. On main this
    // path returned at the work-auth gate with workAuth still "" and did nothing at all.
    const form = screen.getByText("Target Job Preferences").closest("form")!;
    await act(async () => {
      fireEvent.submit(form);
    });

    expect(savePreferences).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith(expect.stringMatching(/still loading/i));

    // Positive control: once the read resolves, the same save goes through.
    await act(async () => {
      reads[0].resolve({ workAuth: AUTHORIZED, roles: ["Engineer"] });
    });
    await waitFor(() => expect((saveButton() as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.submit(form);
    });
    await waitFor(() => expect(savePreferences).toHaveBeenCalledTimes(1));
  });

  it("shows an alert when the read fails, and Retry re-reads instead of leaving a form that discards input", async () => {
    await renderSettings();

    await act(async () => {
      reads[0].reject(new Error("network"));
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/could not load your saved preferences/i);
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);

    // A save in this state must say what is wrong, not fail the work-auth gate in silence.
    await act(async () => {
      fireEvent.submit(screen.getByText("Target Job Preferences").closest("form")!);
    });
    expect(savePreferences).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith(expect.stringMatching(/could not be loaded/i));

    // Retry re-reads, and the form becomes usable when it succeeds.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    });
    expect(getPreferences).toHaveBeenCalledTimes(2);
    await act(async () => {
      reads[1].resolve({ workAuth: AUTHORIZED, roles: [] });
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
  });
});
