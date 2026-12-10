// @vitest-environment jsdom
// The preferences form must not be editable (or savable) until its read has answered, and a failed
// read must show a retry instead of a blank form. Saving is a full-column upsert, so a blank form
// that could be saved would overwrite real values.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const session = vi.hoisted(() => ({
  getAuthUser: vi.fn(),
  getUserPreferences: vi.fn(),
  saveUserPreferences: vi.fn(async () => {}),
  signOutUser: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth/session", () => session);
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null }, error: null }) } }),
}));
vi.mock("@/lib/billing/subscription", () => ({ getUserSubscription: async () => null, cancelAutoRenewSubscription: vi.fn() }));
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

import SettingsPage from "@/app/settings/page";

const USER = { id: "u1", email: "fixture@example.invalid" };
const SAVED = { roles: ["Data Analyst"], workAuth: "I need visa sponsorship.", employmentTypes: ["full-time"] };

const submit = () => screen.queryByRole("button", { name: /Save Preferences|Saving/ });
const retry = () => screen.queryByRole("button", { name: /retry/i });
const flush = () => act(async () => {});

beforeEach(() => {
  session.getAuthUser.mockReset().mockResolvedValue(USER);
  session.getUserPreferences.mockReset();
  session.saveUserPreferences.mockClear();
});
afterEach(() => cleanup());

describe("settings preferences gate", () => {
  it("pending read: the form's submit control is not available until the read resolves", async () => {
    let resolve!: (p: unknown) => void;
    session.getUserPreferences.mockReturnValue(new Promise((r) => (resolve = r)));
    render(<SettingsPage />);
    await flush();
    expect(session.getUserPreferences).toHaveBeenCalledWith(USER.id);
    expect(submit()).toBeNull();

    await act(async () => resolve(SAVED));
    expect(submit()).not.toBeNull();
    expect((screen.getByRole("checkbox", { name: "I need visa sponsorship." }) as HTMLInputElement).checked).toBe(true);
  });

  it("failed read: a retry control is shown, there is no submit control, and retry re-runs the read", async () => {
    session.getUserPreferences.mockRejectedValueOnce(new Error("FIXTURE: read failed"));
    render(<SettingsPage />);
    await flush();
    expect(retry()).not.toBeNull();
    expect(submit()).toBeNull();
    expect(session.saveUserPreferences).not.toHaveBeenCalled();

    session.getUserPreferences.mockResolvedValueOnce(SAVED);
    fireEvent.click(retry()!);
    await flush();
    expect(session.getUserPreferences).toHaveBeenCalledTimes(2);
    expect(retry()).toBeNull();
    expect(submit()).not.toBeNull();
  });
});
