// @vitest-environment jsdom
// 18 Dec, reproduced twice on the Free account: /applications redirected to /pricing?next=%2Ftracker, the pricing page
// promised "Once the payment is confirmed you pick up where you left off", and after paying the reader landed on
// Tracker. /applications is a seven-line wrapper around TrackerPage, so the return path was the tracker's own constant.
// Each route now names its own path, and this pins the one that was wrong.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  pro: { isPro: false, isDefinitive: true } as any,
  user: { id: "applications-user", email: "fixture@example.invalid" } as any,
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
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => h.user }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => h.pro }));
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
  default: ({ children }: any) => <div>{children}</div>,
}));
vi.mock("@/components/shell/AppIconRail", () => ({ default: () => null }));
vi.mock("@/components/shell/AppTopBar", () => ({ default: () => null }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/matcher/TrackerMatchBadge", () => ({ default: () => null }));
vi.mock("@/components/billing/ProLockScreen", () => ({ default: () => <div data-testid="pro-lock" /> }));

import ApplicationsPage from "@/app/applications/page";
import TrackerPage from "@/app/tracker/page";

beforeEach(() => {
  h.pro = { isPro: false, isDefinitive: true };
  h.user = { id: "applications-user", email: "fixture@example.invalid" };
  h.replace.mockClear();
});
afterEach(cleanup);

describe("where a paywalled reader is handed back to", () => {
  it("hands /applications back to /applications", async () => {
    render(<ApplicationsPage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/pricing?next=%2Fapplications"));
  });

  it("still hands /tracker back to /tracker", async () => {
    render(<TrackerPage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/pricing?next=%2Ftracker"));
  });

  // Main, 19 Dec: the signed-out branch carried the same constant, so a visitor who asked for /applications and signed
  // in landed on Tracker - the same wrong page one step earlier in the flow. Both branches now take the same path.
  it("sends a signed-out visitor from /applications to sign in and back to /applications", async () => {
    h.user = null;
    render(<ApplicationsPage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/login?returnTo=%2Fapplications"));
  });

  it("still sends a signed-out visitor from /tracker back to /tracker", async () => {
    h.user = null;
    render(<TrackerPage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/login?returnTo=%2Ftracker"));
  });
});
