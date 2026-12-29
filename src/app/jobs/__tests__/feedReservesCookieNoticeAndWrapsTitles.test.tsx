// @vitest-environment jsdom
/**
 * Two layout defects seen live on 29 Dec 2026, each pinned so a later change cannot quietly put it back.
 *
 * 1. The cookie notice is fixed to the bottom of the viewport until it is dismissed. The feed reserved its measured
 *    height on the LOAD-MORE TAIL only, so a complete list - the common case - had nothing below its last card and the
 *    notice sat over it, about 80px of the card, seen at 360, 390 and 768. The reservation belongs at the end of the
 *    list itself, so it applies with or without a tail.
 * 2. At 768 with the sidebar expanded the card's title box is 202px against a 304px title, and the single-line ellipsis
 *    cut the title. Below the width where the sidebar is permanently present (xl) the title gets two lines and a fixed
 *    two-line height, so a long title does not shift the card; at xl and above the box is wide and one line is right.
 *
 * Mutation for 1: put the padding back on the tail block only -> the first cell reds.
 * Mutation for 2: restore `truncate` on the title -> the second cell reds.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { fixtureJob, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

const ROWS = Array.from({ length: 8 }, (_, i) =>
  fixtureJob(200 + i, {
    id: `wrap-${i}`,
    title: "Senior Principal Application Design and Integration Engineer, Platform Reliability",
    company: "Verified Employer",
    category: "engineering",
  } as any)
);

beforeAll(installBrowserStandIns);

beforeEach(() => {
  resetHarness();
  h.user = null;
  window.localStorage.clear();
  window.history.replaceState({}, "", "/jobs");
  // hasMore false: a COMPLETE list, which is the state the notice used to cover.
  h.transport = async () => page(ROWS as any, false, ROWS.length);
});

afterEach(cleanup);

const cards = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="job-card"]'));

describe("the feed leaves room for the cookie notice", () => {
  it("reserves the notice's height at the end of a complete list, with no load-more tail to carry it", async () => {
    render(<JobsPage />);
    const all = await screen.findAllByTestId("job-card");
    // Walk up from the first card to the nearest ancestor that reserves the notice's height, then check that ancestor
    // holds the whole list. `first.parentElement` was the first cut and it is not the list: each card sits in its own
    // wrapper inside the `space-y-3` container, so the cell read a wrapper's class and reddened on the fix rather than
    // on a regression. Asserting containment is also stronger than the class check alone - the reservation has to be
    // on an element that actually encloses every card, not merely present somewhere in the tree.
    let node: HTMLElement | null = all[0].parentElement;
    let reserving: HTMLElement | null = null;
    while (node) {
      if (node.className.includes("pb-[var(--cm-cookie-notice-height,0px)]")) {
        reserving = node;
        break;
      }
      node = node.parentElement;
    }
    expect(reserving, "the list does not reserve the cookie notice's measured height").not.toBeNull();
    expect(
      reserving!.contains(all[all.length - 1]),
      "the reservation is not on an element that encloses the whole list"
    ).toBe(true);
    // The tail is not on this page, so the reservation cannot be coming from it.
    expect(document.querySelector('[data-testid="jobs-load-more-sentinel"]')).toBeNull();
  });
});

describe("a card's title at the widths where the sidebar squeezes it", () => {
  it("is allowed two lines below xl instead of being cut by the single-line ellipsis", async () => {
    render(<JobsPage />);
    await screen.findAllByTestId("job-card");
    const title = cards()[0].querySelector("h2") as HTMLElement;
    expect(title.className, "the title is back to one truncated line at every width").toContain("line-clamp-2");
    expect(title.className, "the title still carries the single-line ellipsis").not.toMatch(/\btruncate\b/);
    // The two-line height is fixed so a long title does not change the card's height.
    expect(title.className).toContain("min-h-[48px]");
    expect(title.className, "the wide layout must keep one line").toContain("xl:line-clamp-1");
  });
});
