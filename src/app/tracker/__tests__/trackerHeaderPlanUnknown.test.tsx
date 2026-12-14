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
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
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

  it("clears the skeleton even when the billing read never answers", async () => {
    h.hang = true;
    render(<TrackerPage />);

    await screen.findByTestId("tracker-plan-retry");
    expect(document.querySelectorAll(".animate-pulse").length).toBe(0);
    expect(screen.queryByTestId("pro-lock")).toBeNull();
  });

  it("says it could not confirm the plan instead of holding a skeleton that never fills", async () => {
    h.pro = { isPro: false, isDefinitive: false, isLoading: true };
    render(<TrackerPage />);

    await screen.findByTestId("tracker-plan-retry");
    expect(document.querySelectorAll(".animate-pulse").length).toBe(0);
  });

  it("paints no upgrade promo while the plan is unknown, and no lock either", async () => {
    h.pro = { isPro: false, isDefinitive: false, isLoading: true };
    render(<TrackerPage />);

    await screen.findByTestId("tracker-plan-retry");
    expect(screen.queryByTestId("pro-lock")).toBeNull();
  });

  it("still shows the Pro lock screen to a reader we know is Free", async () => {
    render(<TrackerPage />);

    await screen.findByTestId("pro-lock");
    expect(screen.queryByTestId("tracker-plan-retry")).toBeNull();
  });

  it("hands the shell a definitive Free once the answer lands", async () => {
    render(<TrackerPage />);

    await waitFor(() => expect(screen.getAllByTestId("shell-plan").some((n) => n.textContent === "false")).toBe(true));
  });

  it("hands the shell a definitive Pro once the answer lands", async () => {
    h.pro = { isPro: true, isDefinitive: true };
    render(<TrackerPage />);

    await waitFor(() => expect(screen.getAllByTestId("shell-plan").some((n) => n.textContent === "true")).toBe(true));
  });
});
