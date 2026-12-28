// @vitest-environment jsdom
// Siblings 7 and 8 of issue row 39. /profile and /resume set isPro from getProAccessStatus() without
// carrying isDefinitive, then hand that boolean to the resume modals, which treat a boolean prop as a
// definitive answer and silently drop the Pro AI path. While the answer is not definitive the pages
// now pass no plan at all, so the modal resolves it itself.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const billing = vi.hoisted(() => ({ getProAccessStatus: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => billing);
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/profile" }));
const authUser = { id: "u-1", email: "payer@example.invalid", user_metadata: {} };
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => authUser,
  // The page now resolves through the three-outcome call so a timeout cannot read as a sign-out. This mock is the test's
  // own scaffold, so it answers the signed-in outcome the cell expects.
  resolveAuthUser: async () => ({ status: "user", user: authUser }),
}));
const profileRead = vi.hoisted(() => ({ candidate: null as any }));
vi.mock("@/lib/resume/storage", () => ({ getCandidateProfile: async () => profileRead.candidate, saveConfirmedCandidateProfile: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children, isPro }: any) => (
    <div>
      <span data-testid="profile-shell-plan">{isPro === undefined ? "unknown" : String(isPro)}</span>
      {children}
    </div>
  ),
}));
vi.mock("@/components/profile/ProfileDrawers", () => ({ default: () => null }));
vi.mock("@/components/profile/MobileProfileSources", () => ({
  default: ({ isPro }: any) => (
    <div data-testid="sources-probe" data-pro={isPro === undefined ? "undefined" : String(isPro)} />
  ),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ProfilePage from "@/app/profile/page";

afterEach(() => {
  cleanup();
  profileRead.candidate = null;
});

describe("/profile hands the resume surfaces a plan only when it is definitive", () => {
  it("a non-definitive answer passes no plan", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: false, status: "unknown" });
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByTestId("sources-probe")).toBeTruthy());
    expect(screen.getByTestId("sources-probe").getAttribute("data-pro")).toBe("undefined");
  });

  it("draws the profile even when the billing read never answers", async () => {
    profileRead.candidate = { confirmedAt: "2026-12-01T00:00:00Z", name: "Priya Raman", email: "priya@example.invalid", skills: [], experience: [], education: [] };
    billing.getProAccessStatus.mockReturnValue(new Promise(() => {}));
    render(<ProfilePage />);

    await waitFor(() => expect(screen.getByText(/Priya Raman/)).toBeTruthy());
  });

  it("the page shell paints no plan while the answer is not definitive", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: false, status: "unknown" });
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByTestId("profile-shell-plan")).toBeTruthy());
    expect(screen.getByTestId("profile-shell-plan").textContent).toBe("unknown");
  });

  it("the page shell still says Free once the answer is definitive", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: true, status: "none" });
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByTestId("profile-shell-plan")).toBeTruthy());
    expect(screen.getByTestId("profile-shell-plan").textContent).toBe("false");
  });

  it("a definitive Free answer still passes Free", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: true, status: "none" });
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByTestId("sources-probe")).toBeTruthy());
    expect(screen.getByTestId("sources-probe").getAttribute("data-pro")).toBe("false");
  });

  it("a definitive Pro answer still passes Pro", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: true, isDefinitive: true, status: "active" });
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByTestId("sources-probe")).toBeTruthy());
    expect(screen.getByTestId("sources-probe").getAttribute("data-pro")).toBe("true");
  });
});
