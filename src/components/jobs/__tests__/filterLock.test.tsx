// @vitest-environment jsdom
// Owner, 14 Dec: the filter lock is one rule read by every width. The page-level suite
// (src/app/jobs/__tests__/lockedFilterPaywall.test.tsx) covers the desktop bar and the <640px phone sheet
// through the real page; this one pins the two components the page cannot reach in that harness: the
// 640-767px sheet, and the bar's own contract when no paywall is wired (nothing is drawn locked).
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import JobFilterBar, { type JobFilterValues } from "../JobFilterBar";
import MobileFilterSheet from "../MobileFilterSheet";

const base: JobFilterValues = {
  location: "",
  category: "",
  level: "",
  jobType: "",
  workModel: "",
  datePosted: "all",
  hidden: false,
  sort: "match",
};

const renderBar = (extra: Record<string, unknown> = {}) =>
  render(
    <JobFilterBar
      filters={base}
      onChange={vi.fn()}
      onClearAll={vi.fn()}
      activeCount={0}
      hiddenCount={0}
      onOpenAllFilters={vi.fn()}
      onOpenMobileFilters={vi.fn()}
      isMobileFiltersOpen={false}
      mobileFiltersTriggerRef={{ current: null }}
      hasConfirmedResume={false}
      {...extra}
    />
  );

afterEach(() => cleanup());

describe("JobFilterBar: locked for a Free reader, silent when no paywall is wired", () => {
  it("every filter except the category chip is a lock, and each tap names the filter it opens the paywall for", () => {
    const onLockedFilterTap = vi.fn();
    renderBar({ isPro: false, onLockedFilterTap });

    const expected: Array<[string, string]> = [
      ["Country filter: Pro feature", "Country"],
      ["Level filter: Pro feature", "Level"],
      ["Job type filter: Pro feature", "Job type"],
      ["Work model filter: Pro feature", "Work model"],
      ["Date posted filter: Pro feature", "Date posted"],
      ["Experience filter: Pro feature", "Experience"],
      ["Min Salary filter: Pro feature", "Min Salary"],
      ["Source filter: Pro feature", "Source"],
      ["Company filter: Pro feature", "Company"],
      ["Hidden Jobs: Pro feature", "Hidden Jobs"],
      ["All filters: Pro feature", "All Filters"],
    ];
    for (const [name, label] of expected) {
      const chip = screen.getByRole("button", { name }) as HTMLButtonElement;
      // A lock that cannot be tapped is the bug this replaces.
      expect(chip.disabled, `${name} must stay tappable`).toBe(false);
      fireEvent.click(chip);
      expect(onLockedFilterTap).toHaveBeenLastCalledWith(label);
    }
    expect(onLockedFilterTap).toHaveBeenCalledTimes(expected.length);
  });

  it("the locked All Filters chip carries the tour's filters anchor, so the step exists at desktop width too", () => {
    // Owner, 14 Dec: the tour showed five steps on the phone and four on the desktop, and the missing one was filters.
    // The step anchors on [data-tour="tour-filters"], which sat on the All Filters BUTTON - and a free reader never
    // gets that button, the lock replaces it with this chip. The anchor has to follow the control wherever it renders.
    renderBar({ isPro: false, onLockedFilterTap: vi.fn() });
    const lockedAllFilters = screen.getByRole("button", { name: "All filters: Pro feature" });
    expect(lockedAllFilters.getAttribute("data-tour")).toBe("tour-filters");
  });

  it("the category chip is not locked and never calls the paywall", () => {
    const onLockedFilterTap = vi.fn();
    renderBar({ isPro: false, onLockedFilterTap });
    const category = screen.getByRole("button", { name: /^Job category filter:/ }) as HTMLButtonElement;
    expect(category.disabled).toBe(false);
    fireEvent.click(category);
    expect(onLockedFilterTap).not.toHaveBeenCalled();
    // Its own picker opened, which is what a working filter does.
    expect(screen.getByRole("dialog", { name: "Filter by Job Category" })).toBeTruthy();
  });

  it("with no paywall wired nothing is drawn locked, so the bar never shows a lock it cannot act on", () => {
    renderBar({ isPro: false });
    // The two chips that were always Pro-only keep their old labels; none of the newly locked ones is drawn.
    for (const name of [
      "Country filter: Pro feature",
      "Level filter: Pro feature",
      "Job type filter: Pro feature",
      "Work model filter: Pro feature",
      "Date posted filter: Pro feature",
      "Experience filter: Pro feature",
      "Min Salary filter: Pro feature",
      "Source filter: Pro feature",
      "All filters: Pro feature",
    ]) {
      expect(screen.queryByRole("button", { name }), `${name} must not be drawn`).toBeNull();
    }
    expect((screen.getByRole("button", { name: /^Job type filter:/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("an unknown plan draws no lock even when the paywall is wired", () => {
    renderBar({ isPro: false, planUnknown: true, onLockedFilterTap: vi.fn() });
    expect(screen.queryByRole("button", { name: /: Pro feature$/ })).toBeNull();
  });

  it("a Pro reader keeps every filter and no lock is drawn", () => {
    renderBar({ isPro: true, onLockedFilterTap: vi.fn() });
    expect(screen.queryByRole("button", { name: /: Pro feature$/ })).toBeNull();
  });
});

describe("MobileFilterSheet (640-767px): category stays usable, everything else is a lock that opens the paywall", () => {
  const renderSheet = (extra: Record<string, unknown> = {}) =>
    render(
      <MobileFilterSheet
        isOpen
        onClose={vi.fn()}
        filters={base}
        onApply={vi.fn()}
        onResetAll={vi.fn()}
        activeCount={0}
        hiddenCount={0}
        triggerRef={{ current: null }}
        {...extra}
      />
    );

  it("draws the job category select and locks every other field", () => {
    const onLockedFilterTap = vi.fn();
    renderSheet({ isPro: false, onLockedFilterTap });

    // The one filter a Free reader keeps.
    expect(screen.getByLabelText("Select Job Category")).toBeTruthy();

    const locked = [
      "Job Type",
      "Work Model",
      "Country",
      "Experience Level",
      "Date Posted",
      "Minimum Base Salary",
      "Source Type",
      "Company",
      "View Hidden Positions",
    ];
    for (const label of locked) {
      const row = screen.getByRole("button", { name: `${label}: Pro feature` });
      fireEvent.click(row);
      expect(onLockedFilterTap).toHaveBeenLastCalledWith(label);
    }
    // None of the locked controls is still on screen as a working input.
    expect(screen.queryByLabelText("Company")).toBeNull();
    expect(screen.queryByLabelText("City or specific area")).toBeNull();
  });

  it("a Pro reader gets the real controls and no lock", () => {
    renderSheet({ isPro: true, onLockedFilterTap: vi.fn() });
    expect(screen.queryByRole("button", { name: /: Pro feature$/ })).toBeNull();
    expect(screen.getByLabelText("Company")).toBeTruthy();
  });
});
