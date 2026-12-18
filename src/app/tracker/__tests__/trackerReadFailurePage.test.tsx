// @vitest-environment jsdom
// The tracker page has always had a failure state - "Unable to Load Tracker Pipeline" with Retry Connection - and it
// was unreachable: the storage layer swallowed a failed or timed-out read and returned the local copy alone, so an
// account whose applications exist only on the server was shown an empty board. That reads as "you have applied to
// nothing", which is the false empty state the owner named on 10 Dec.
//
// The page now asks for the read's own answer: apps plus readFailed. Asserted on the rendered page, so a page that
// ignores the flag draws the empty board and turns this red.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  read: { apps: [] as any[], readFailed: false },
  replace: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: h.replace, push: h.push }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => <a href={href} {...p}>{children}</a>,
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "tracker-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("@/lib/tracker/storage", () => ({
  getTrackedApplications: async () => h.read.apps,
  readTrackedApplications: async () => h.read,
  updateApplicationStage: vi.fn(),
  updateApplicationNotes: vi.fn(),
  deleteApplicationFromTracker: vi.fn(),
  addApplicationToTracker: vi.fn(),
}));
// The page reads the tracked jobs in one batch as well as one at a time; a mock that omits the batch call makes the
// page throw inside a promise nobody awaits, which vitest reports as an unhandled error and fails the run even though
// every assertion here passes (seen 18 Dec, on the base tree too). Stubbed to the empty batch: this file is about the
// read's failure state, not about job detail.
vi.mock("@/lib/jobs/service", () => ({ getLiveJobById: async () => null, getLiveJobsByIds: async () => [] }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/components/shell/AppIconRail", () => ({ default: () => null }));
vi.mock("@/components/shell/AppTopBar", () => ({ default: () => null }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/matcher/TrackerMatchBadge", () => ({ default: () => null }));
vi.mock("@/components/billing/ProLockScreen", () => ({ default: () => <div data-testid="pro-lock" /> }));

import TrackerPage from "@/app/tracker/page";

const ROW = {
  id: "app-1", jobId: "job-1", company: "Acme", title: "Senior Engineer", location: "Remote",
  stage: "applied", appliedAt: new Date().toISOString(), createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

beforeEach(() => {
  h.read = { apps: [], readFailed: false };
  h.replace.mockClear();
  h.push.mockClear();
});
afterEach(cleanup);

describe("a tracker read that could not answer is not an empty tracker", () => {
  it("shows the failure state with its retry, not an empty board", async () => {
    h.read = { apps: [], readFailed: true };
    render(<TrackerPage />);

    expect(await screen.findByText("Unable to Load Tracker Pipeline")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Retry Connection/i })).toBeTruthy();
  });

  it("a read that answered with nothing is still an empty tracker, with no failure state", async () => {
    h.read = { apps: [], readFailed: false };
    render(<TrackerPage />);

    // The board draws (the empty column carries its own sentence); the failure heading must not appear.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Unable to Load Tracker Pipeline")).toBeNull();
  });

  it("rows we do have are shown even when the server read failed", async () => {
    h.read = { apps: [ROW], readFailed: true };
    render(<TrackerPage />);

    expect(await screen.findByText("Senior Engineer")).toBeTruthy();
    expect(screen.queryByText("Unable to Load Tracker Pipeline")).toBeNull();
  });
});
