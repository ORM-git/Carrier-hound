// @vitest-environment jsdom
/**
 * A date window the reader picks is SAVED (main, 28 Dec 2026, from the live sweep).
 *
 * The live walk found that no UI path wrote a saved date window at all: selecting Past week, pressing Confirm and
 * reloading left `careermonke_preferences.date_posted` null while the URL and the control read Past week, and the
 * neighbouring country and job type saves worked. The writer already has the column (`session.ts:862` writes it only
 * when the row carries `datePosted`); nothing ever set it.
 *
 * These cells render the page and read what it saves and what it sends.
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
const savedRow = () => session.save.mock.calls[session.save.mock.calls.length - 1]?.[0] as any;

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

describe("a date window the reader picks is saved", () => {
  it("writes the chosen window and keeps the rest of the row", async () => {
    // The row the page loaded, with values that a partial save would erase.
    h.prefs = { countryCode: "IN", country: "India", datePosted: null, roles: ["Frontend Developer"], minSalary: 1200000, locations: ["Bengaluru, India"] } as any;
    await mount();

    fireEvent.click(control());
    const dialog = screen.getByRole("dialog", { name: "Filter by Date Posted" });
    fireEvent.click(within(dialog).getByLabelText("Past week"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await settle();

    expect(session.save, "choosing a window saved nothing - the defect the live sweep found").toHaveBeenCalled();
    const row = savedRow();
    expect(row.datePosted).toBe("7d");
    // Spread, not a partial row: `saveUserPreferences` is a full-row upsert and every neighbouring field must survive.
    expect(row.roles).toEqual(["Frontend Developer"]);
    expect(row.minSalary).toBe(1200000);
    expect(row.countryCode).toBe("IN");
    expect(row.locations).toEqual(["Bengaluru, India"]);
  });

  it("and a reload finds it", async () => {
    // The row the save above writes.
    h.prefs = { countryCode: "IN", datePosted: "7d" } as any;
    await mount();

    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Past week");
    expect(sentWindow(), "the saved window did not reach the request after the reload").toBe("7d");
  });

  it("while Any time still clears it - the guard", async () => {
    // The other direction, which must survive this card: owner, 20 Dec 2026.
    h.prefs = { countryCode: "IN", datePosted: "7d" } as any;
    await mount();

    fireEvent.click(control());
    const dialog = screen.getByRole("dialog", { name: "Filter by Date Posted" });
    fireEvent.click(within(dialog).getByLabelText("Any time"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await settle();

    expect(savedRow()?.datePosted).toBeNull();
    expect(sentWindow()).toBeNull();
  });

  it("and a window that arrives in the URL is not a change, so it is not written", async () => {
    // A shared link must not overwrite the reader's own preference: the same rule as the salary floor ("a restore is
    // not a change"). The URL carries a window, the saved row carries none, and nothing is saved.
    h.prefs = { countryCode: "IN" } as any;
    window.history.replaceState(null, "", "/jobs?sort=match&datePosted=7d");
    h.isPro = true;
    h.proDefinitive = true;
    h.desktop = true;
    render(<JobsPage />);
    await settle();

    expect(control().getAttribute("aria-label")).toBe("Date posted filter: Past week");
    expect(session.save, "a URL restore wrote the reader's saved row").not.toHaveBeenCalled();
  });
});
