// @vitest-environment jsdom
// Owner, 18 Dec (analytics spec item 4): the tracker had no events at all, so the one screen where a reader does the
// work (moves a card, writes a note, removes a row, searches) was invisible. These are the two that a test can drive
// without a drag gesture: the search, and a delete.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  apps: [] as any[],
  deleteApp: vi.fn(),
  stage: vi.fn(),
  notes: vi.fn(),
  add: vi.fn(),
}));

// Stable identities: a fresh router object per render re-runs every effect that depends on it, and the page loops.
const router = { replace: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={href} {...p}>{children}</a> }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "tracker-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("@/lib/tracker/storage", () => ({
  getTrackedApplications: async () => h.apps,
  readTrackedApplications: async () => ({ apps: h.apps, readFailed: false }),
  updateApplicationStage: (...a: any[]) => h.stage(...a),
  updateApplicationNotes: (...a: any[]) => h.notes(...a),
  deleteApplicationFromTracker: (...a: any[]) => h.deleteApp(...a),
  addApplicationToTracker: (...a: any[]) => h.add(...a),
}));
vi.mock("@/lib/jobs/service", () => ({ getLiveJobById: async () => null, getLiveJobsByIds: async () => [] }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/components/shell/AppIconRail", () => ({ default: () => null }));
vi.mock("@/components/shell/AppTopBar", () => ({ default: () => null }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/matcher/TrackerMatchBadge", () => ({ default: () => null }));
vi.mock("@/components/billing/ProLockScreen", () => ({ default: () => <div data-testid="pro-lock" /> }));

const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import TrackerPage from "@/app/tracker/page";

const row = (id: string, title: string) => ({
  id, jobId: `job-${id}`, company: "Acme", title, location: "Remote", stage: "applied",
  appliedAt: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});
const calls = (name: string) => ph.phCapture.mock.calls.filter(([e]) => e === name);

beforeEach(() => {
  h.apps = [row("app-1", "Senior Engineer"), row("app-2", "Staff Engineer")];
  Object.values(ph).forEach((f) => f.mockReset());
  h.deleteApp.mockReset().mockResolvedValue(undefined);
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the tracker's events", () => {
  it("reports a delete once the write resolved", async () => {
    render(<TrackerPage />);
    await waitFor(() => expect(screen.getAllByTitle("Remove application").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTitle("Remove application")[0]);
    // Row 249: Remove opens the in-page confirm instead of the native dialog, so the delete happens on the confirm
    // press. The extra step is the behaviour under test, not test friction.
    fireEvent.click(await screen.findByTestId("confirm-remove-application-confirm"));
    await waitFor(() => expect(h.deleteApp).toHaveBeenCalled());
    await waitFor(() => expect(calls("tracker_application_deleted")).toHaveLength(1));
    expect((calls("tracker_application_deleted")[0][1] as any).app_id).toBe("app-1");
  }, 20000);

  it("reports a search once the reader has typed, with the count it answered", async () => {
    render(<TrackerPage />);
    const box = await screen.findByPlaceholderText("Search by title or company...");
    fireEvent.change(box, { target: { value: "staff" } });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    await waitFor(() => expect(calls("tracker_search_performed")).toHaveLength(1));
    const props = calls("tracker_search_performed")[0][1] as any;
    expect(props.query_length).toBe(5);
    expect(props.result_count).toBe(1);
  }, 20000);

  it("reports a created application once the write resolved, with the company and whether it has a url", async () => {
    h.add.mockResolvedValue({ ...row("app-new", "New Role"), id: "app-new" });
    render(<TrackerPage />);
    await waitFor(() => expect(screen.getAllByTitle("Remove application").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole("button", { name: /add application/i })[0]);
    const company = await screen.findByPlaceholderText("e.g. Stripe, Airbnb, Datadog");
    fireEvent.change(company, { target: { value: "Acme Corp" } });
    const title = await screen.findByPlaceholderText("e.g. Senior Full-Stack Engineer");
    fireEvent.change(title, { target: { value: "Staff Engineer" } });
    fireEvent.submit(title.closest("form")!);
    await waitFor(() => expect(h.add).toHaveBeenCalled());
    await waitFor(() => expect(calls("tracker_application_created")).toHaveLength(1));
    expect(calls("tracker_application_created")[0][1]).toMatchObject({ company: "Acme Corp", has_url: false });
  }, 20000);
});

describe("one added application, one card (live defect, 20 Dec 2026)", () => {
  // Live: Add application on /tracker rendered the same card twice and the count read 2 until a reload showed 1.
  // addApplicationToTracker writes storage, which fires careermonke_tracker_updated, whose listener reloads the list;
  // the create handler then prepended the same row on top of that reload. This cell models both halves in the order
  // the defect took them: the row lands in the store, the event fires, and only then does the create promise resolve.
  it("does not render a second card when the storage event already reloaded the row", async () => {
    render(<TrackerPage />);
    await waitFor(() => expect(screen.getAllByTestId("tracker-card").length).toBe(2));

    const added = row("app-3", "Design Lead");
    h.add.mockImplementation(async () => {
      h.apps = [added, ...h.apps];
      window.dispatchEvent(new Event("careermonke_tracker_updated"));
      // The reload the event starts has to land before the create promise resolves, which is the order the live
      // defect took: the listener's own read finished first, and the prepend then added a second copy on top.
      await new Promise((r) => setTimeout(r, 40));
      return added;
    });

    fireEvent.click(screen.getByRole("button", { name: /add application/i }));
    fireEvent.change(screen.getByPlaceholderText("e.g. Stripe, Airbnb, Datadog"), { target: { value: "Acme" } });
    fireEvent.change(screen.getByPlaceholderText("e.g. Senior Full-Stack Engineer"), { target: { value: "Design Lead" } });
    fireEvent.click(screen.getByRole("button", { name: /save application/i }));

    await waitFor(() => expect(screen.getAllByTestId("tracker-card").length).toBe(3));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(screen.getAllByTestId("tracker-card").length).toBe(3);
  });
});
