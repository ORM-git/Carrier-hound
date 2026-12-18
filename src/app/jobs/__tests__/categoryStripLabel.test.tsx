// @vitest-environment jsdom
// Row 95 (17 Dec): with AI & Machine Learning selected, the Current filters strip read "Category ai-ml" while the
// same page read "AI & Machine Learning" in Suggested Searches. The rows were right; the label was the raw slug.
// The strip resolved the pick to the taxonomy's canonical slug and labelled it with the picker's map, which does not
// carry that slug. Asserted on the rendered panel, so deleting the fix puts the slug back on screen.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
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

const PREFS = { countryCode: "IN", employmentTypes: ["full-time"], workModels: ["remote"] };

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
}

const panel = () => {
  const section = screen.getByText("Current filters").closest("section");
  if (!section) throw new Error("Current filters panel not found");
  return within(section as HTMLElement);
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "strip-label-user", email: "fixture@example.invalid" };
  h.prefs = PREFS;
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the Current filters strip names the category the reader picked", () => {
  it("AI & Machine Learning reads as its name, not the stored slug", async () => {
    await mount("/jobs?category=ai");
    expect(panel().getByText("AI & Machine Learning")).toBeTruthy();
    expect(panel().queryByText("ai-ml")).toBeNull();
  });

  it("the canonical slug in the URL reads the same way", async () => {
    await mount("/jobs?category=ai-ml");
    expect(panel().getByText("AI & Machine Learning")).toBeTruthy();
    expect(panel().queryByText("ai-ml")).toBeNull();
  });

  it("the filter bar button and the Active chip name the category the same way the panel does", async () => {
    // #2692 fixed the panel and left the two surfaces a reader actually taps and reads. Measured live on buildId
    // ebedc785599c: the panel said "AI & Machine Learning" while the bar button and the Active chip both said "ai-ml".
    // All three are asserted together, on one multi-word category, so a fix that lands in one place and misses the
    // others cannot pass again.
    await mount("/jobs?category=ai-ml");

    const bar = screen.getByRole("button", { name: "Job category filter: AI & Machine Learning" });
    expect(bar.textContent).toContain("AI & Machine Learning");
    expect(bar.textContent).not.toContain("ai-ml");

    // The Active chip: the category chip inside the active-filters row, which carries the same label and a remove
    // control named after the raw value.
    const chip = screen.getByLabelText("Remove category filter ai-ml").closest("span") as HTMLElement | null;
    expect(chip).not.toBeNull();
    expect(chip!.textContent).toContain("AI & Machine Learning");
    expect(chip!.textContent).not.toContain("ai-ml");

    expect(panel().getByText("AI & Machine Learning")).toBeTruthy();
    expect(panel().queryByText("ai-ml")).toBeNull();
  });

  it("a category that already had a label keeps it", async () => {
    await mount("/jobs?category=writing");
    expect(panel().getByText("Writing & Content Creation")).toBeTruthy();
  });
});
