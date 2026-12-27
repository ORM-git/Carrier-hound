// @vitest-environment jsdom
// Owner report 11 Dec: the header printed "free" and "Upgrade to Pro" on a plan the page had not read. The tracker
// already tracks isProDefinitive and holds the whole page back until the billing answer lands, but it handed the
// shell a raw boolean. Undefined now means unknown. Pass isPro={isPro} again and the first test goes red.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  pro: { isPro: false, isDefinitive: true } as any,
  hang: false,
  replace: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: h.replace, push: h.push }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "tracker-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: async () => (h.hang ? new Promise(() => {}) : h.pro),
}));
vi.mock("@/lib/tracker/storage", () => ({
  getTrackedApplications: async () => [],
  readTrackedApplications: async () => ({ apps: [], readFailed: false }),
  updateApplicationStage: vi.fn(),
  updateApplicationNotes: vi.fn(),
  deleteApplicationFromTracker: vi.fn(),
  addApplicationToTracker: vi.fn(),
}));
vi.mock("@/lib/jobs/service", () => ({ getLiveJobById: async () => null }));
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
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/matcher/TrackerMatchBadge", () => ({ default: () => null }));
vi.mock("@/components/billing/ProLockScreen", () => ({ default: () => <div data-testid="pro-lock" /> }));

import TrackerPage from "@/app/tracker/page";

beforeEach(() => {
  h.pro = { isPro: false, isDefinitive: true };
  h.hang = false;
});
afterEach(cleanup);

describe("/tracker header and a plan it has not read", () => {
  it("hands the shell no plan while the billing answer is not definitive", async () => {
    h.pro = { isPro: false, isDefinitive: false, isLoading: true };
    render(<TrackerPage />);

    await waitFor(() => expect(screen.getAllByTestId("shell-plan").length).toBeGreaterThan(0));
    const plans = screen.getAllByTestId("shell-plan").map((n) => n.textContent);
    expect(plans.every((p) => p === "unknown")).toBe(true);
  });

  // Main, 19 Dec 2026: "Hold the skeleton until the plan answers, but with a hard bound, and when the bound expires
  // treat the plan as unknown-but-paywalled... On a revenue surface the default has to be closed." So the skeleton is
  // held, and the exit when the bound runs out is the paywall - never the board, which would give Pro away to anyone
  // whose billing read is slow. These three replace the tests that pinned the old "could not confirm your plan" panel,
  // which is the shape a cold first visit actually saw instead of the paywall.
  it("holds the skeleton while the plan is still being read", async () => {
    h.hang = true;
    render(<TrackerPage />);

    await screen.findByText("TRACKER", { exact: false }).catch(() => null);
    expect(document.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("fails closed to the paywall when the billing read never answers", async () => {
    h.hang = true;
    render(<TrackerPage />);

    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/pricing?next=%2Ftracker"), { timeout: 6000 });
    expect(document.querySelectorAll(".animate-pulse").length).toBe(0);
    expect(screen.queryByTestId("pro-lock")).toBeNull();
  });

  it("pays an unknown plan through rather than painting the board", async () => {
    h.pro = { isPro: false, isDefinitive: false, isLoading: true };
    render(<TrackerPage />);

    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/pricing?next=%2Ftracker"), { timeout: 6000 });
    expect(screen.queryByTestId("pro-lock")).toBeNull();
    // The board's own furniture must not be on screen: an unknown plan is not a licence to show Pro content.
    expect(screen.queryByTestId("tracker-plan-retry")).toBeNull();
  });

  // Owner, 17 Dec 2026: a paywall is replaced by the pricing page. A reader we know is Free is sent there, with the
  // tracker as the way back, instead of being shown a lock screen that sells on the page it blocks.
  it("sends a reader we know is Free to the pricing page instead of a lock screen", async () => {
    render(<TrackerPage />);

    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/pricing?next=%2Ftracker"));
    expect(screen.queryByTestId("pro-lock")).toBeNull();
    expect(screen.queryByTestId("tracker-plan-retry")).toBeNull();
  });

  it("hands the shell a definitive Pro once the answer lands", async () => {
    h.pro = { isPro: true, isDefinitive: true };
    render(<TrackerPage />);

    await waitFor(() => expect(screen.getAllByTestId("shell-plan").some((n) => n.textContent === "true")).toBe(true));
  });
});
