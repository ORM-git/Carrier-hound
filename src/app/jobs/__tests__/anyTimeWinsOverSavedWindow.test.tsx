// @vitest-environment jsdom
/**
 * The saved date window is a default, never an override (main, 28 Dec 2026).
 *
 * The display fix (#3981, then the three-surface card) made the controls honest about a window the request was
 * applying. It left the REQUEST applying that window after the reader declined it: "Any time" was "" in the session,
 * `stricterDatePosted("", "3d")` returns "3d", and the saved row travelled with the request unchanged. The reader's
 * most explicit statement was the one statement the feed could not receive.
 *
 * These cells render the page and read the params it builds (`h.calls`), not a line of its source: the first cut of
 * the row-205 fix pinned a string and shipped a block whose names did not resolve, so the pin was green on a tree that
 * did not compile.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";
import { stricterDatePosted } from "@/lib/preferences/feedConstraints";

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

/**
 * The window the request actually applies: the browsing value and the saved one folded the way the service folds them
 * (`service.ts:847`). Asserting on the params the page sends, not on a helper the fix introduced, is what keeps this
 * cell honest - it was red on the tree before the fix, where the saved row travelled through untouched.
 */
const sentWindow = () => {
  const sent = h.calls[h.calls.length - 1];
  return stricterDatePosted(sent?.datePosted ?? null, sent?.preferences?.datePosted ?? null) ?? null;
};

const settle = async () => {
  await act(async () => { await flush(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};

async function mount() {
  h.isPro = true;
  h.proDefinitive = true;
  h.desktop = true;
  // `sort=match` is what puts the reader on the personalized feed, and the saved constraints only travel with it
  // (`savedFeedScope` is built for that sort). Without it this cell would be measuring a request that never carried
  // the saved window at all, and would be green for the wrong reason.
  window.history.replaceState(null, "", "/jobs?sort=match");
  render(<JobsPage />);
  await settle();
}

const control = () => screen.getByRole("button", { name: /^Date posted filter:/ });

beforeEach(() => {
  installBrowserStandIns();
  resetHarness();
  session.save.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  // The saved feed constraints are a flag-gated path; the reader in these cells is on the enforced side.
  process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true";
  h.user = { id: "u-1", email: "reader@example.com" } as any;
  h.prefs = { countryCode: "IN", datePosted: "3d" } as any;
  h.transport = async () => page([fixtureJob(1, { type: "full-time" })], false, 1);
});
afterEach(() => { cleanup(); delete process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS; });

describe("an explicit Any time wins over the saved window", () => {
  it("drops it from the request, from the control and from the stored row - the bar's own path", async () => {
    await mount();
    // Before: the saved window is what the request carries, and the control says so.
    expect(sentWindow(), "the saved window did not reach the request at all - the cell would be green either way").toBe("3d");
    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Past 3 days");

    fireEvent.click(control());
    const dialog = screen.getByRole("dialog", { name: "Filter by Date Posted" });
    fireEvent.click(within(dialog).getByLabelText("Any time"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await settle();

    // Cell 1: the request no longer applies the window the reader just declined.
    expect(sentWindow(), "the request still applied a window the reader had declined").toBeNull();
    // Cell 2: the control says so on the click, not on the next preferences read.
    // row 205 supersedes the earlier no-label-change rule on this card; `all` was a raw-value fallback, not a label.
    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Any time");
    expect(control().getAttribute("data-saved-preference")).toBeNull();
    // And the stored row goes with it, so a reload cannot bring it back.
    expect(session.save).toHaveBeenCalled();
    expect((session.save.mock.calls[session.save.mock.calls.length - 1][0] as any).datePosted).toBeNull();
  });

  it("and a reload finds it still cleared", async () => {
    // The row the save above writes. Nothing else changes, so this isolates "the stored window is gone" from
    // "the session declined it this time". A session that has expressed nothing reads "Any time" on the face: the
    // label change is the reviewer's separate card, and this cell is about the window, not the words.
    h.prefs = { countryCode: "IN", datePosted: null } as any;
    await mount();

    expect(sentWindow()).toBeNull();
    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Any time");
  });

  it("the drawer's Any time reaches the stored row too - one behaviour, not one per control", async () => {
    await mount();
    expect(sentWindow()).toBe("3d");

    fireEvent.click(screen.getByRole("button", { name: "Open all filters drawer" }));
    const dialog = screen.getByRole("dialog", { name: "All Filters" });
    fireEvent.click(within(dialog).getByLabelText("Clear date posted"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await settle();

    // The request stops applying it immediately, before the save has landed.
    expect(sentWindow(), "the drawer's Any time left the saved window in the request").toBeNull();
    // Cell 5, the unification: the stored row is cleared from this path as well, exactly as from the bar.
    expect(session.save, "the drawer's Any time did not clear the stored window").toHaveBeenCalled();
    expect((session.save.mock.calls[session.save.mock.calls.length - 1][0] as any).datePosted).toBeNull();
    // row 205 supersedes the earlier no-label-change rule on this card; `all` was a raw-value fallback, not a label.
    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Any time");
  });

  it("and the default survives when the session has said nothing - the guard", async () => {
    // A fix that dropped the saved window for everybody would pass every cell above and be wrong here: the saved
    // window is a default for a session that has expressed nothing, and it still applies.
    await mount();

    expect(sentWindow()).toBe("3d");
    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Past 3 days");
    expect(control().getAttribute("data-saved-preference")).toBe("true");
    expect(session.save).not.toHaveBeenCalled();
  });
});
