// @vitest-environment jsdom
/**
 * Row 205: the Date posted bar read "Any time" while a saved window still filtered the feed.
 *
 * The request carries the stricter of the bar's window and the reader's saved one (service.ts:828), so the Current
 * filters panel, built from the bar's own value, said nothing while the list was filtered - a filter the reader could
 * neither see nor take off from this screen.
 *
 * This cell renders the page rather than pinning a line of its source. The first cut of this fix pinned a string and
 * shipped a block whose names did not resolve, so the pin was green on a tree that did not compile.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

// The mock declares its arguments so `mock.calls` is a tuple of that shape: an untyped `vi.fn()` makes `calls` an empty
// tuple, and reading [0] off it is TS2493 rather than a value.
const session = vi.hoisted(() => ({
  save: vi.fn(async (_prefs: Record<string, any>, _userId?: string) => undefined),
}));
vi.mock("@/lib/auth/session", async () => {
  const base = await (await import("./jobsHarness")).sessionMock();
  return { ...base, saveUserPreferences: session.save };
});
vi.mock("@/lib/jobs/useRequiredYearsCapability", () => ({ useRequiredYearsCapability: () => ({
  ready: null, checking: false, capabilities: { industryFilter: true, companyTypeFilter: true }, refresh: vi.fn(async () => true),
}) }));
vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

beforeEach(() => {
  installBrowserStandIns();
  resetHarness();
  session.save.mockClear();
  // The saved feed constraints are a flag-gated path; the reader in this cell is on the enforced side.
  process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true";
  h.user = { id: "u-1", email: "reader@example.com" } as any;
  h.prefs = { countryCode: "IN", datePosted: "3d" } as any;
  h.transport = async () => ({ jobs: [fixtureJob(1, { type: "full-time" })], totalCount: 1, hasNextPage: false, nextCursor: null });
});
afterEach(() => { cleanup(); delete process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS; });

describe("the Current filters panel names the window the request applies", () => {
  it("names the saved window in the panel, and removes it", async () => {
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await act(async () => { await flush(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    const remove = screen.getByLabelText(/Remove the posted filter/i);
    // The panel's own row, next to its "Posted" label (the saved-preferences list names it too, hence getAllByText).
    const postedRow = screen.getByText("Posted").closest("div")!;
    expect(postedRow.textContent).toContain("Past 3 days");

    await act(async () => { fireEvent.click(remove); await flush(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    // The removal goes through the bar's own "Any time" path, which clears the stored window.
    expect(session.save).toHaveBeenCalled();
    const saved = session.save.mock.calls[session.save.mock.calls.length - 1][0] as any;
    expect(saved.datePosted).toBeNull();
  });
});

/**
 * Row 205, the control half.
 *
 * The panel cell above proves the panel names the window. This one proves the CONTROL does: the live build showed the
 * Active strip and the Current filters panel both reading "Past 3 days" while the Date posted control still read
 * "Date posted filter: Any time" in its aria-label and "Date Posted" on its face - because the chip read the session's
 * own value (`filters.datePosted`), which the saved-window load never writes, while the strip and panel read the
 * applied window. Two sources for one value, and the control had the one the request does not use.
 *
 * The third cell is the one that keeps the fix honest: with the constraint flag off the request applies no window, so
 * the control must read "Any time" even though the reader's row still holds one. A control that showed the saved row
 * instead of the applied window would pass the first two cells and be wrong here.
 */
describe("the Date posted control reads the window the request applies (row 205)", () => {
  const control = () => screen.getByRole("button", { name: /^Date posted filter:/ });

  async function mountPro() {
    // The date control is a Pro one: a Free reader gets the lock chip, so this half is only visible on a Pro tier.
    h.isPro = true;
    h.proDefinitive = true;
    h.desktop = true;
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await act(async () => { await flush(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  }

  it("shows the saved window on the control, the same value the panel prints", async () => {
    await mountPro();

    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Past 3 days");
    expect(control().textContent).toContain("Past 3 days");
    // Marked as coming from the saved row, the way the other pre-selected controls are.
    expect(control().getAttribute("data-saved-preference")).toBe("true");

    // One source: the panel's own row says the same thing the control says.
    const postedRow = screen.getByText("Posted").closest("div")!;
    expect(postedRow.textContent).toContain("Past 3 days");
  });

  it("reads Any time when the reader has no saved window", async () => {
    h.prefs = { countryCode: "IN" } as any;
    await mountPro();

    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Any time");
    expect(control().getAttribute("data-saved-preference")).toBeNull();
  });

  it("still removes the saved window from the control that now shows it", async () => {
    // The removal half worked before this card and must keep working on the new display: the chip reads "Past 3 days"
    // and the popover opens on that window, so the reader taps Any time and confirms - the same path the panel's own
    // remove button uses, and the one that clears the STORED window rather than only the chip.
    await mountPro();
    fireEvent.click(control());
    const dialog = screen.getByRole("dialog", { name: "Filter by Date Posted" });
    expect((within(dialog).getByLabelText("Past 3 days") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog).getByLabelText("Any time"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await act(async () => { await flush(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(session.save).toHaveBeenCalled();
    const savedRow = session.save.mock.calls[session.save.mock.calls.length - 1][0] as any;
    expect(savedRow.datePosted).toBeNull();
    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Any time");
  });

  it("reads Any time when the request applies no window, even though the saved row holds one", async () => {
    // The flag off is the reader whose saved window is not applied to this request. The panel drops the row (that is
    // the cell above's sibling case), and the control must drop the window with it.
    delete process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS;
    await mountPro();

    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Any time");
  });
});
