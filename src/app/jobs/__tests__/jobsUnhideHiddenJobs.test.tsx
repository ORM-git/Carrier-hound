// @vitest-environment jsdom
// Row 86: the Hidden Jobs view promises "you can unhide them anytime" but shipped no unhide
// control (the hidden card's own button re-hid the job and pushed a duplicate id, so the
// count badge counted entries, not jobs). These tests pin the fix: a per-card Unhide in the
// hidden view and a deduped Hide. Desktop only: phones have no Hidden Jobs view at all.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const KEY = `cm_hidden_jobs_${USER.id}`;
const storedHidden = () => JSON.parse(localStorage.getItem(KEY) || "[]");
const titles = () =>
  Array.from(new Set(screen.queryAllByRole("heading", { level: 2 }).map((e) => e.textContent?.trim()).filter((t) => t?.startsWith("Fixture"))));

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await flush();
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  h.user = USER;
  h.isPro = true;
  h.desktop = true;
  h.router.replace.mockImplementation((u: string) => window.history.replaceState(null, "", u));
  const jobs = [fixtureJob(1), fixtureJob(2), fixtureJob(3)];
  h.transport = async () => page(jobs, false, 3);
  localStorage.setItem(KEY, JSON.stringify([jobs[0].id]));
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("desktop Hidden Jobs view: unhide (row 86)", () => {
  it("a hidden card offers Unhide, not Hide, and clicking it empties the hidden list", async () => {
    await mount("/jobs?hidden=true");
    expect(titles()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Hide position" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Unhide position" }));
    await flush();
    expect(storedHidden()).toHaveLength(0);
    expect(screen.getByText("No hidden positions")).toBeTruthy();
  });

  it("the card menu's Remove From List also unhides in the hidden view", async () => {
    await mount("/jobs?hidden=true");
    fireEvent.click(screen.getAllByRole("button", { name: "More options for this job" })[0]);
    await flush();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove From List" }));
    await flush();
    expect(storedHidden()).toHaveLength(0);
  });

  it("hiding two jobs from the feed stores each id once, in order", async () => {
    await mount("/jobs");
    fireEvent.click(screen.getAllByRole("button", { name: "Hide position" })[0]);
    await flush();
    fireEvent.click(screen.getAllByRole("button", { name: "Hide position" })[0]);
    await flush();
    const stored = storedHidden();
    expect(stored).toHaveLength(3); // the pre-seeded id plus two newly hidden ones
    expect(new Set(stored).size).toBe(stored.length);
  });
});

describe("desktop Hidden Jobs view is Pro-only (owner, 13 Dec: the chip drew a Lock and stayed clickable)", () => {
  it("a Free reader opening ?hidden=true gets the normal feed, not the hidden row, and a locked chip", async () => {
    h.isPro = false;
    h.proDefinitive = true;
    await mount("/jobs?hidden=true");
    // The hidden id is still in local storage; the view that would show it is what must not open.
    expect(storedHidden()).toHaveLength(1);
    expect(titles()).not.toContain("Fixture Analyst 1");
    expect(titles().length).toBeGreaterThan(1); // the ordinary feed, not an error state
    const chip = screen.getByRole("button", { name: "Hidden Jobs: Pro feature" }) as HTMLButtonElement;
    // Owner, 14 Dec: the lock is a button, not a dead control. Owner, 17 Dec 2026: its tap now goes to the pricing
    // page rather than drawing a paywall over the feed.
    expect(chip.disabled).toBe(false);
    fireEvent.click(chip);
    await flush();
    expect(h.router.push).toHaveBeenCalledWith(expect.stringMatching(/^\/pricing\?next=/));
    expect(screen.queryByTestId("locked-filter-paywall")).toBeNull();
    // The param is stripped by the existing sync rather than left on a URL that does nothing.
    expect(window.location.search).not.toContain("hidden=true");
  });

  it("the same reader on the same URL as Pro still gets the hidden view", async () => {
    h.isPro = true;
    h.proDefinitive = true;
    await mount("/jobs?hidden=true");
    expect(titles()).toEqual(["Fixture Analyst 1"]);
    expect((screen.getByRole("button", { name: "Toggle Hidden Jobs" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
