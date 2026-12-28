// @vitest-environment jsdom
// 28 Dec 2026. /profile used to treat a failed auth read as a sign-out: getAuthUser() answered null on a timeout and the
// page called router.replace("/login?returnTo=/profile"). A signed-in reader on a slow network was thrown at the login
// page by a network condition. The rule now: only the auth server's own rejection redirects; a timeout shows the shell
// with a retry. These cells pin the page side of it - resolveAuthUser's three outcomes are pinned in
// src/lib/auth/resolveAuthUser.test.ts.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const auth = vi.hoisted(() => ({ resolution: null as any }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: vi.fn().mockResolvedValue({ isPro: false, isDefinitive: false }) }));
const replaceSpy = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceSpy, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/profile",
}));
const authUser = { id: "u-1", email: "reader@example.invalid", user_metadata: {} };
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => authUser,
  resolveAuthUser: async () => auth.resolution,
}));
const spanSpy = vi.hoisted(() => vi.fn((_name: string, _op: string, fn: () => unknown) => fn()));
vi.mock("@/lib/monitoring/clientSpan", () => ({ withClientSpan: spanSpy }));
vi.mock("@/lib/resume/storage", () => ({ getCandidateProfile: async () => null, saveConfirmedCandidateProfile: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: any) => <div>{children}</div>,
}));
vi.mock("@/components/profile/ProfileDrawers", () => ({ default: () => null }));
vi.mock("@/components/profile/MobileProfileSources", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ProfilePage from "@/app/profile/page";

afterEach(() => {
  cleanup();
  replaceSpy.mockClear();
});

describe("/profile does not read a failed auth read as a sign-out", () => {
  it("stays on the page with a retry when the auth read could not answer", async () => {
    auth.resolution = { status: "unavailable" };
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByTestId("profile-session-unavailable")).toBeTruthy());
    expect(screen.getByText(/Try again/i)).toBeTruthy();
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it("redirects when the auth server rejected the session", async () => {
    auth.resolution = { status: "signed-out" };
    render(<ProfilePage />);
    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith("/login?returnTo=/profile"));
    expect(screen.queryByTestId("profile-session-unavailable")).toBeNull();
  });

  it("names the profile load in a span once the reader is resolved", async () => {
    auth.resolution = { status: "user", user: authUser };
    render(<ProfilePage />);
    await waitFor(() => expect(spanSpy).toHaveBeenCalledWith("profile.loadProfileData", "ui.load", expect.any(Function)));
  });

  it("renders the profile when the reader is resolved", async () => {
    auth.resolution = { status: "user", user: authUser };
    render(<ProfilePage />);
    await waitFor(() => expect(screen.queryByTestId("profile-session-unavailable")).toBeNull());
    expect(replaceSpy).not.toHaveBeenCalled();
  });
});
