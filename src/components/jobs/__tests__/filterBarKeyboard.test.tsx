// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import JobFilterBar, { JobFilterValues } from "../JobFilterBar";

/**
 * The keyboard and screen-reader contract for the desktop filter bar, pinned as one test rather than a habit.
 *
 * A live walk reported the whole bar as StaticText in divs, with nothing keyboard reachable. On build d4573372274d it
 * is not: every control is a <button> with an accessible name, focusable, and present as a button in the accessibility
 * tree (checked live at desktop width, all thirteen). This test is what keeps that true - if a control is ever
 * rendered as a div with an onClick, or loses its name, the assertions below fail.
 */

const base: JobFilterValues = {
  location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match",
};

const renderBar = (over: Partial<JobFilterValues> = {}, opts: { locked?: boolean } = {}) =>
  render(
    <JobFilterBar
      filters={{ ...base, ...over }}
      onChange={vi.fn()}
      // A Free reader's bar: every control but category is a locked chip. This is the state the walk described, and
      // the state the unlocked assertions above never reach.
      {...(opts.locked ? { onLockedFilterTap: vi.fn(), isPro: false } : {})}
      onClearAll={vi.fn()}
      activeCount={0}
      hiddenCount={0}
      onOpenAllFilters={vi.fn()}
      onOpenMobileFilters={vi.fn()}
      isMobileFiltersOpen={false}
      mobileFiltersTriggerRef={{ current: null }}
      hasConfirmedResume={false}
    />
  );

/** Every control on the desktop bar, by the name a screen reader announces. */
const CONTROLS = [
  /Location filter/,
  /Job category filter/,
  /Level filter/,
  /Job type filter/,
  /Sort by/,
  /Work model filter/,
  /Date posted filter/,
  /Experience filter/,
  /Min Salary filter/,
  /Source filter/,
  /Company filter/,
  /Toggle Hidden Jobs/,
  /Open all filters drawer/,
];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ countries: [] }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the desktop filter bar is operable by keyboard alone", () => {
  it("every control is a real button with an accessible name, and can hold focus", () => {
    renderBar();
    for (const name of CONTROLS) {
      // The bar renders a phone and a desktop tree; the control may exist in both, so take the first match.
      const el = screen.getAllByRole("button", { name })[0];
      expect(el.tagName, `${name} is not a button`).toBe("BUTTON");
      expect(el.getAttribute("aria-label") || el.textContent?.trim(), `${name} has no name`).toBeTruthy();
      (el as HTMLElement).focus();
      expect(document.activeElement, `${name} cannot take focus`).toBe(el);
    }
  });

  it("no filter label is bare text in a div: each one lives inside its button", () => {
    renderBar();
    for (const label of ["Level", "Work model", "Date Posted", "Experience", "Min Salary", "Source", "Company", "Hidden Jobs"]) {
      const text = screen.getAllByText(label)[0];
      expect(text.closest("button"), `${label} is not inside a button`).not.toBeNull();
    }
  });

  it("a control opens its popover on activation and Escape closes it and gives focus back", async () => {
    renderBar();
    const trigger = screen.getByRole("button", { name: /Level filter/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    // Enter and Space on a <button> both dispatch a click; this is the activation a keyboard reader performs.
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
    expect(document.activeElement).toBe(trigger);
  });

  it("a Free reader's locked bar is buttons too, not a row of dead labels", () => {
    renderBar({}, { locked: true });
    for (const label of ["Level", "Work model", "Date Posted", "Experience", "Min Salary", "Source", "Company"]) {
      const el = screen.getAllByRole("button", { name: new RegExp(`${label} filter: Pro feature`, "i") })[0];
      expect(el, `${label} has no button`).toBeTruthy();
      expect(el.tagName).toBe("BUTTON");
      (el as HTMLElement).focus();
      expect(document.activeElement).toBe(el);
    }
  });

  it("negative control: a label in a div, with no button around it, fails the same assertions", () => {
    // No handler on the fixture: what this pins is the shape - text in a div with no button ancestor - not an
    // interaction, and a click handler here would only teach the linter to ignore a real one later.
    const { container } = render(<div data-testid="fake-control">Level</div>);
    expect(container.querySelector('[data-testid="fake-control"]')!.closest("button")).toBeNull();
    expect(screen.queryByRole("button", { name: /Level/ })).toBeNull();
  });
});
