// @vitest-environment jsdom
/**
 * A filter pill's pick is a DRAFT: it becomes a filter only when the popover's own commit control is used, and closing
 * the popover without it discards the pick.
 *
 * This cell exists because of how a live report went. A careful reader, on a Pro session with a working instrument,
 * reported "the pill dropdowns do not apply" with four readings: pick a country in the pill, close, and nothing
 * happens - no request, no chip, no URL change, while the radio sits checked. That is exactly what a discarded draft
 * looks like, and the commit control was there the whole time under a label the reader was not looking for. Nothing was
 * broken; the behaviour is standard for a popover with a commit control.
 *
 * So the cell pins the behaviour, not the wording: pick a country, close without committing, and the reader is left
 * with no filter and no request. It deliberately does NOT name the commit control's label - the label is a product
 * decision, and a cell that reddened on a rename would make a one-word decision look like a regression.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/useRequiredYearsCapability", () => ({ useRequiredYearsCapability: () => ({
  ready: null, checking: false, capabilities: { industryFilter: true, companyTypeFilter: true }, refresh: vi.fn(async () => true),
}) }));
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

let reads = 0;

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

beforeEach(() => {
  installBrowserStandIns();
  resetHarness();
  reads = 0;
  // Pro, so the Country chip is a real control rather than a locked chip - the lock set is not this cell's subject.
  h.isPro = true;
  h.user = { id: "u-1", email: "reader@example.com" } as any;
  h.transport = async () => {
    reads += 1;
    return { jobs: [fixtureJob(1, { type: "full-time" }), fixtureJob(2, { type: "contract" })], totalCount: 2, hasNextPage: false, nextCursor: null };
  };
});
afterEach(cleanup);

describe("a pill pick that is not committed leaves the reader where they were", () => {
  it("picking a country and closing the popover applies nothing and asks for nothing", async () => {
    await mount("/jobs");
    const trigger = screen.getByRole("button", { name: /Location filter/i });
    expect(trigger.getAttribute("aria-label"), "the fixture starts with no country").toBe("Location filter: All");
    const readsBefore = reads;

    // Open the pill and pick a country. This is the reader's whole interaction before they close it.
    await act(async () => { fireEvent.click(trigger); await flush(); });
    const dialog = screen.getByRole("dialog", { name: /Filter by Location/i });
    const firstCountry = dialog.querySelector('input[type="radio"]') as HTMLInputElement | null;
    expect(firstCountry, "the country list did not render").not.toBeNull();
    await act(async () => { fireEvent.click(firstCountry as HTMLInputElement); await flush(); });
    // The pick landed in the draft: this is the checked control the live report saw.
    expect((dialog.querySelector('input[type="radio"]') as HTMLInputElement).checked).toBe(true);

    // Close without committing.
    await act(async () => { fireEvent.keyDown(document, { key: "Escape" }); await flush(); });

    // Nothing applied, and nothing was asked for.
    expect(screen.queryByRole("dialog", { name: /Filter by Location/i }), "the popover did not close").toBeNull();
    expect(trigger.getAttribute("aria-label"), "a discarded draft became a filter").toBe("Location filter: All");
    expect(reads, "a discarded draft fired a feed read").toBe(readsBefore);
  });
});
