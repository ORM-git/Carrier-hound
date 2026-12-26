// @vitest-environment jsdom
/**
 * Rows 179, 120 and 121: one salary floor, three surfaces that disagreed about it.
 *
 * 179: the Active chip read "Min Salary: $250k+" beside a Current filters panel reading "2.5L+ per year" for the same
 * request - two labels, two currencies, one floor. 120: a saved floor was applied while the control read "Any salary".
 * 121: the floor was invisible in the Active filters row altogether.
 *
 * The fix is one currency and one formatter behind all three. These cells hold the three together so they cannot drift
 * apart again: the chip and the panel name the same floor the same way, the chip can clear it, and the control is
 * seeded from the saved floor rather than showing nothing.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import JobFilterBar, { type JobFilterValues } from "@/components/jobs/JobFilterBar";
import { salaryFloorLabel } from "@/lib/jobs/filterValueLabels";

const PAGE = readFileSync(resolve(__dirname, "../page.tsx"), "utf8");

const baseFilters: JobFilterValues = {
  location: "",
  category: "",
  level: "",
  jobType: "",
  workModel: "",
  datePosted: "all",
  sort: "match",
};

function renderBar(filters: Partial<JobFilterValues>, salaryCurrency: string | null, onChange = vi.fn()) {
  render(
    <JobFilterBar
      salaryCurrency={salaryCurrency}
      filters={{ ...baseFilters, ...filters }}
      onChange={onChange}
      onClearAll={vi.fn()}
      activeCount={1}
      onOpenAllFilters={vi.fn()}
      onOpenMobileFilters={vi.fn()}
      isMobileFiltersOpen={false}
      mobileFiltersTriggerRef={{ current: null }}
      hasConfirmedResume={false}
    />
  );
  return onChange;
}

afterEach(cleanup);

describe("one salary floor, three surfaces", () => {
  it("179: the Active chip names the floor in the currency the request sends, not in dollars", () => {
    renderBar({ salaryMin: "250000" }, "INR");
    // The row's own number: 250000 in rupees is 2.5L, and the chip must not print it as dollars.
    expect(screen.getAllByText(/Min Salary: ₹2\.5L\+/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Min Salary: \$250k\+/)).toBeNull();
  });

  it("179: the chip and the Current filters panel come from one formatter, so one screen cannot say it two ways", () => {
    const panelLabel = salaryFloorLabel(250000, "INR"); // what page.tsx:4162 renders for the same floor
    renderBar({ salaryMin: "250000" }, "INR");
    const chip = screen.getAllByText(/Min Salary:/)[0];
    // The chip drops the period suffix for width; everything else is the panel's own label.
    expect(chip.textContent).toContain(panelLabel.replace("/year", ""));
  });

  it("121: the chip can be removed, and removing it clears the floor", () => {
    const onChange = renderBar({ salaryMin: "250000" }, "INR");
    fireEvent.click(screen.getByLabelText("Remove salary filter"));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ salaryMin: "" }));
  });

  it("120: the control is seeded from the saved floor rather than showing nothing", () => {
    // The seed is the page's: a saved floor the request did not name becomes the reader's own filter, so the control
    // shows the number that is filtering the feed.
    expect(PAGE).toContain("savedSalaryFloorSeed(requestSearch, preferences.minSalary)");
    // And the bar's floor and the panel's floor are the same resolved currency, not two resolutions.
    expect(PAGE).toContain("salaryFloorLabel(selectedSalaryMin, salaryFloorCurrency)");
    expect(PAGE).toContain("salaryCurrency={salaryFloorCurrency}");
  });
});
