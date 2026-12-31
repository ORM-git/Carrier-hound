// @vitest-environment jsdom
// Row 559: any Update from the phone filter sheet sent the country as "all", so one phone filter turned an India feed
// into a worldwide one. Every Apply dismissed all four saved values, whatever the reader had touched, and a dismissed
// value goes to the feed as "all". The rule here: an Apply changes only what the reader changed in the sheet.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

const last = () => h.calls[h.calls.length - 1];
const phone = () => within(screen.getByRole("dialog", { name: "Filter positions" }));

async function openSheet(kind: "phone" | "tablet" | "desktop") {
  h.desktop = kind !== "phone";
  render(<JobsPage />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: kind === "desktop" ? "Open all filters drawer" : "Open filter settings" }));
  await flush(4);
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.isPro = true;
  h.user = { id: "u-1", email: "reader@example.invalid" };
  h.prefs = {
    roles: [], categories: [], employmentTypes: ["full-time"], locations: ["Austin"], remotePreference: "remote",
    country: "United States", countryCode: "US", onboardingCompleted: true, updatedAt: "2026-12-31T00:00:00.000Z",
  };
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 2);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("an Apply changes only what the reader changed in the sheet", () => {
  // What the feed was asked for before the sheet was touched, and must still be asked for after it.
  const saved = { countryCode: "US", countryChosen: false, jobType: "full-time" };

  it("phone: one date filter is applied, and the saved country, cities and job type stay", async () => {
    await openSheet("phone");
    expect(last()).toMatchObject(saved);
    fireEvent.click(phone().getByLabelText("Past week"));
    fireEvent.click(phone().getByRole("button", { name: "Update" }));
    await flush(4);
    expect(last()).toMatchObject({ ...saved, datePosted: "7d" });
    expect(last().workModel).not.toBe("all");
  });

  it("phone: a country picked here and then taken off is still a change, and makes the feed worldwide", async () => {
    window.history.replaceState(null, "", "/jobs?country=DE");
    await openSheet("phone");
    expect(last().countryCode).toBe("DE");
    fireEvent.click(phone().getByRole("button", { name: "Remove filter Germany" }));
    fireEvent.click(phone().getByRole("button", { name: "Update" }));
    await flush(4);
    expect(last()).toMatchObject({ countryCode: "all", jobType: "full-time" });
  });

  it("phone: Reset filters takes every saved value off, also with one filter picked after it", async () => {
    await openSheet("phone");
    fireEvent.click(phone().getByRole("button", { name: "Reset filters" }));
    fireEvent.click(phone().getByLabelText("Past week"));
    fireEvent.click(phone().getByRole("button", { name: "Update" }));
    await flush(4);
    expect(last()).toMatchObject({ countryCode: "all", jobType: "all", workModel: "all", datePosted: "7d" });
  });

  it("tablet: one filter is applied and the rest stays; Reset takes the saved values off", async () => {
    await openSheet("tablet");
    const sheet = () => within(screen.getByRole("dialog", { name: "Filter positions" }));
    fireEvent.click(sheet().getByRole("button", { name: "Past week" }));
    fireEvent.click(sheet().getByRole("button", { name: "Apply" }));
    await flush(4);
    expect(last()).toMatchObject({ ...saved, datePosted: "7d" });
    fireEvent.click(screen.getByRole("button", { name: "Open filter settings" }));
    await flush(4);
    fireEvent.click(sheet().getByRole("button", { name: "Reset" }));
    fireEvent.click(sheet().getByRole("button", { name: "Apply" }));
    await flush(4);
    expect(last()).toMatchObject({ countryCode: "all", jobType: "all" });
  });

  it("desktop drawer: one filter is applied, and the saved country, cities and job type stay", async () => {
    await openSheet("desktop");
    const drawer = within(screen.getByRole("dialog", { name: "All Filters" }));
    fireEvent.change(drawer.getByLabelText("Company"), { target: { value: "example" } });
    fireEvent.click(drawer.getByRole("button", { name: "Confirm" }));
    await flush(4);
    expect(last()).toMatchObject({ ...saved, company: "example" });
    expect(last().workModel).not.toBe("all");
  });

  it("desktop drawer: the country it opens on can still be taken off", async () => {
    await openSheet("desktop");
    const drawer = within(screen.getByRole("dialog", { name: "All Filters" }));
    fireEvent.click(drawer.getByText("Country: US").parentElement!.querySelector("button")!);
    fireEvent.click(drawer.getByRole("button", { name: "Confirm" }));
    await flush(4);
    expect(last()).toMatchObject({ countryCode: "all", jobType: "full-time" });
  });

  it("desktop drawer: Reset All takes every saved value off", async () => {
    await openSheet("desktop");
    const drawer = within(screen.getByRole("dialog", { name: "All Filters" }));
    fireEvent.click(drawer.getByRole("button", { name: "Reset All" }));
    fireEvent.click(drawer.getByRole("button", { name: "Confirm" }));
    await flush(4);
    expect(last()).toMatchObject({ countryCode: "all", jobType: "all", workModel: "all" });
  });
});
