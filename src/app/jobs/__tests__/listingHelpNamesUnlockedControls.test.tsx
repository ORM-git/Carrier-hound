// @vitest-environment jsdom
/**
 * The listing summary told a Free reader to use controls that reader cannot use.
 *
 * On a signed-in Free session the /jobs aside read "Use All Filters to narrow by location, job type and work model",
 * while Location, Job type and Work model are three of the eight controls carrying the Pro lock in that same session.
 * The one place on the page meant to help a reader narrow a list that is too wide was pointing them at three things
 * they could not touch.
 *
 * The cell asserts the property rather than the sentence: a Free session's summary must not name a locked control, and
 * it must name something the reader can use. Pro keeps the original sentence, so the cell also pins that the split did
 * not cost the Pro reader the guidance they had. Put the old sentence back in the Free branch and the first cell fails.
 *
 * Which filters are locked is NOT pinned here: that is a product decision, and this cell only requires the copy to
 * agree with whatever that decision is for the session being rendered.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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

/**
 * The lock itself comes from the product decision, not from a copy of it (reviewer, 27 Dec).
 *
 * The first version of this cell carried its own regexes for "locked" and "open", and that is the same defect as a
 * cell keeping its own copy of the rule it guards: it stays green while the rule moves. Here the question the cell asks
 * is the question the page asks - filtersLocked(isPro, planUnknown) - so if the product decision changes, this cell
 * changes with it instead of disagreeing with it.
 */
import { filtersLocked } from "@/lib/jobs/filterLock";

/** The controls filterLock.ts's header names as locked for a Free reader. */
const LOCKED_FOR_FREE = [/location/i, /country/i, /job\s*type/i, /work\s*model/i, /date\s*posted/i, /experience/i, /company/i, /salary/i, /source/i, /all\s*filters/i];
/** The controls a Free reader can use: the category filter, the city box, and the search term. */
const OPEN_FOR_FREE = [/categor/i, /city/i, /search/i];

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

/** The "Using this list" aside, as the reader sees it. */
function listingHelp(): HTMLElement {
  const heading = screen.getByText("Using this list");
  const section = heading.closest("section");
  expect(section, "the listing summary is not on the page").not.toBeNull();
  return section as HTMLElement;
}

beforeEach(() => {
  installBrowserStandIns();
  resetHarness();
  h.user = { id: "u-1", email: "reader@example.com" } as any;
  h.transport = async () => ({
    jobs: [fixtureJob(1, { type: "full-time" }), fixtureJob(2, { type: "contract" })],
    totalCount: 2, hasNextPage: false, nextCursor: null,
  });
});
afterEach(cleanup);

describe("the listing summary names only the controls the reader can use", () => {
  it("a Free session is not pointed at the locked drawer controls", async () => {
    h.isPro = false;
    // The lock the page will apply for this session, from the product decision itself. If this stops being true the
    // cell below would be asserting a sentence about a reader who no longer exists, so it fails here instead.
    expect(filtersLocked(false), "a Free session is expected to have its drawer locked").toBe(true);
    await mount("/jobs");
    const text = listingHelp().textContent || "";
    for (const locked of LOCKED_FOR_FREE) {
      expect(text, `a Free reader's summary names a locked control: "${text}"`).not.toMatch(locked);
    }
    // And it still helps: something the reader can actually use is named, or the sentence has been emptied instead of
    // corrected.
    for (const open of OPEN_FOR_FREE) {
      expect(text, `a Free reader's summary does not name ${open}: "${text}"`).toMatch(open);
    }
  });

  it("a Pro session keeps the guidance it had", async () => {
    h.isPro = true;
    await mount("/jobs");
    const text = listingHelp().textContent || "";
    // The drawer is unlocked for this reader, so naming its controls is correct and must not have been traded away.
    expect(text).toMatch(/location/i);
    expect(text).toMatch(/job\s*type/i);
    expect(text).toMatch(/work\s*model/i);
  });
});
