// @vitest-environment jsdom
// The tracker reads its badges in one bounded request, not one per tracked row.
//
// Before this, every tracked application with a jobId cost its own single-id read, capped at 60 per page load and with
// no badge at all past the cap. The page now asks getLiveJobsByIds once for the whole set. This test fails if the page
// goes back to a read per row: getLiveJobsByIds would not be called, and getLiveJobById would be.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  apps: [] as any[],
  byIds: null as any,
  byId: null as any,
}));

const uuid = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => <a href={href} {...p}>{children}</a>,
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "tracker-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("@/lib/tracker/storage", () => ({
  getTrackedApplications: async () => h.apps,
  readTrackedApplications: async () => ({ apps: h.apps, readFailed: false }),
  updateApplicationStage: vi.fn(),
  updateApplicationNotes: vi.fn(),
  deleteApplicationFromTracker: vi.fn(),
  addApplicationToTracker: vi.fn(),
}));
vi.mock("@/lib/jobs/service", () => ({
  getLiveJobsByIds: (...args: any[]) => h.byIds(...args),
  getLiveJobById: (...args: any[]) => h.byId(...args),
}));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/components/shell/AppIconRail", () => ({ default: () => null }));
vi.mock("@/components/shell/AppTopBar", () => ({ default: () => null }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/matcher/TrackerMatchBadge", () => ({ default: () => null }));
vi.mock("@/components/billing/ProLockScreen", () => ({ default: () => <div data-testid="pro-lock" /> }));

import TrackerPage from "@/app/tracker/page";

beforeEach(() => {
  h.apps = [1, 2, 3, 4, 5].map((n) => ({
    id: `app-${n}`,
    jobId: uuid(n),
    title: `Role ${n}`,
    company: `Company ${n}`,
    location: "Remote",
    salaryText: null,
    applyUrl: null,
    stage: "applied",
    appliedAt: new Date().toISOString(),
  }));
  h.byIds = vi.fn(async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { id, matchScore: 71 }])));
  h.byId = vi.fn(async () => null);
});
afterEach(cleanup);

describe("the tracker reads its badges in one request", () => {
  it("asks for every tracked job id in a single call, and never per row", async () => {
    render(<TrackerPage />);

    await waitFor(() => expect(h.byIds).toHaveBeenCalled());
    expect(h.byIds).toHaveBeenCalledTimes(1);
    const asked = h.byIds.mock.calls[0][0] as string[];
    expect(asked.sort()).toEqual([1, 2, 3, 4, 5].map(uuid).sort());
    // The per-row read is what this replaced. If it comes back, the fan-out is back.
    expect(h.byId).not.toHaveBeenCalled();
  });
});

// Row 191: a job saved as a Free reader is stored with the server's mask word in place of its employer.
describe("a job that was saved while its employer was hidden", () => {
  it("shows the employer when the live row has one, and Company hidden when it does not", async () => {
    h.apps = h.apps.slice(0, 2).map((app) => ({ ...app, company: "Verified Employer" }));
    h.byIds = vi.fn(async () => ({ [uuid(1)]: { id: uuid(1), company: "Acme Rockets" } }));
    const { container } = render(<TrackerPage />);
    await waitFor(() => expect(screen.getAllByText("Acme Rockets").length).toBeGreaterThan(0));
    expect(screen.getAllByText("Company hidden").length).toBeGreaterThan(0);
    expect(container.innerHTML).not.toMatch(/verified employer/i);
  });
});
